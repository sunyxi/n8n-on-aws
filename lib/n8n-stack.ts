import * as cdk from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as efs from 'aws-cdk-lib/aws-efs';
import * as rds from 'aws-cdk-lib/aws-rds';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import * as route53 from 'aws-cdk-lib/aws-route53';
import * as targets from 'aws-cdk-lib/aws-route53-targets';
import { Construct } from 'constructs';

export class N8nStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    // 配置参数 - 从环境变量读取，如果没有设置则使用默认值
    const config = {
      vpcCidr: process.env.VPC_CIDR || '10.0.0.0/16',
      n8nImage: process.env.N8N_IMAGE || 'n8nio/n8n:latest',
      n8nPort: parseInt(process.env.N8N_PORT || '5678'),
      dbPort: parseInt(process.env.DB_PORT || '5432'),
      dbName: process.env.DB_NAME || 'n8n',
      dbUsername: process.env.DB_USERNAME || 'n8nuser',
      // CPU和内存配置 (Fargate支持的组合)
      cpu: parseInt(process.env.FARGATE_CPU || '512'), // 0.5 vCPU
      memory: parseInt(process.env.FARGATE_MEMORY || '1024'), // 1 GB
      desiredCount: parseInt(process.env.DESIRED_COUNT || '1'),
      // N8N认证配置
      n8nAuthUser: process.env.N8N_BASIC_AUTH_USER || 'admin',
      n8nAuthPassword: process.env.N8N_BASIC_AUTH_PASSWORD || 'changeme123',
      // DNS和SSL配置
      domainName: process.env.DOMAIN_NAME,
      hostedZoneName: process.env.HOSTED_ZONE_NAME,
      enableSsl: process.env.ENABLE_SSL === 'true',
      // IP访问限制配置
      allowedIps: process.env.ALLOWED_IPS ? process.env.ALLOWED_IPS.split(',').map(ip => ip.trim()) : [],
    };

    // 1. VPC和网络配置
    const vpc = new ec2.Vpc(this, 'N8nVpc', {
      cidr: config.vpcCidr,
      maxAzs: 2, // 使用2个可用区以支持高可用性
      enableDnsHostnames: true,
      enableDnsSupport: true,
      subnetConfiguration: [
        {
          // 公有子网 - 用于NAT网关和未来的负载均衡器
          cidrMask: 24,
          name: 'N8n-Public-Subnet',
          subnetType: ec2.SubnetType.PUBLIC,
        },
        {
          // 私有子网 - 用于ECS任务、RDS和EFS
          cidrMask: 24,
          name: 'N8n-Private-Subnet',
          subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS,
        },
        {
          // 隔离子网 - 专门用于数据库
          cidrMask: 24,
          name: 'N8n-DB-Subnet',
          subnetType: ec2.SubnetType.PRIVATE_ISOLATED,
        },
      ],
    });

    // VPC Endpoints for AWS services (降低成本，避免NAT网关流量)
    vpc.addGatewayEndpoint('S3Endpoint', {
      service: ec2.GatewayVpcEndpointAwsService.S3,
    });

    // 2. RDS Aurora PostgreSQL数据库

    // 数据库凭证密钥
    const dbSecret = new secretsmanager.Secret(this, 'DatabaseSecret', {
      description: 'N8N Aurora PostgreSQL credentials',
      generateSecretString: {
        secretStringTemplate: JSON.stringify({ username: config.dbUsername }),
        generateStringKey: 'password',
        excludeCharacters: '"@/\\',
        includeSpace: false,
        passwordLength: 32,
      },
    });

    // 数据库安全组
    const dbSecurityGroup = new ec2.SecurityGroup(this, 'DatabaseSecurityGroup', {
      vpc,
      description: 'Security group for N8N Aurora PostgreSQL database',
      allowAllOutbound: false,
    });

    // 创建Aurora PostgreSQL集群
    const dbCluster = new rds.DatabaseCluster(this, 'N8nAuroraCluster', {
      engine: rds.DatabaseClusterEngine.auroraPostgres({
        version: rds.AuroraPostgresEngineVersion.VER_13_9,
      }),
      credentials: rds.Credentials.fromSecret(dbSecret, config.dbUsername),
      defaultDatabaseName: config.dbName,
      vpc,
      vpcSubnets: {
        subnetType: ec2.SubnetType.PRIVATE_ISOLATED,
      },
      securityGroups: [dbSecurityGroup],

      // Aurora Serverless v2配置 (成本优化)
      serverlessV2MinCapacity: 0.5, // 最小ACU
      serverlessV2MaxCapacity: 1,   // 最大ACU
      writer: rds.ClusterInstance.serverlessV2('writer', {
        publiclyAccessible: false,
      }),

      // 备份配置
      backup: {
        retention: cdk.Duration.days(7),
      },
      deletionProtection: false, // 对于开发环境设置为false，生产环境应该设置为true

      // 存储加密
      storageEncrypted: true,

      // 使用默认的PostgreSQL 13参数组
      parameterGroup: rds.ParameterGroup.fromParameterGroupName(
        this,
        'AuroraParameterGroup',
        'default.aurora-postgresql13'
      ),
    });

    // 为数据库集群创建标签
    cdk.Tags.of(dbCluster).add('Name', 'N8N-Aurora-Cluster');
    cdk.Tags.of(dbCluster).add('Environment', 'Development');
    cdk.Tags.of(dbCluster).add('Application', 'N8N');
    // 3. EFS文件系统配置

    // EFS安全组
    const efsSecurityGroup = new ec2.SecurityGroup(this, 'EfsSecurityGroup', {
      vpc,
      description: 'Security group for N8N EFS file system',
      allowAllOutbound: false,
    });

    // EFS文件系统
    const fileSystem = new efs.FileSystem(this, 'N8nFileSystem', {
      vpc,
      encrypted: true,
      lifecyclePolicy: efs.LifecyclePolicy.AFTER_30_DAYS, // 30天后转移到IA存储类
      performanceMode: efs.PerformanceMode.GENERAL_PURPOSE,
      throughputMode: efs.ThroughputMode.BURSTING,
      removalPolicy: cdk.RemovalPolicy.DESTROY, // 开发环境可以删除，生产环境应该设置为RETAIN
      securityGroup: efsSecurityGroup,
      vpcSubnets: {
        subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS,
      },
    });

    // 创建EFS访问点，用于n8n数据目录
    const efsAccessPoint = new efs.AccessPoint(this, 'N8nEfsAccessPoint', {
      fileSystem,
      path: '/n8n-data',
      createAcl: {
        ownerUid: '1000',
        ownerGid: '1000',
        permissions: '0755',
      },
      posixUser: {
        uid: '1000',
        gid: '1000',
      },
    });

    // 为EFS文件系统创建标签
    cdk.Tags.of(fileSystem).add('Name', 'N8N-EFS');
    cdk.Tags.of(fileSystem).add('Environment', 'Development');
    cdk.Tags.of(fileSystem).add('Application', 'N8N');

    // 4. Application Load Balancer (ALB) 配置

    // ALB安全组
    const albSecurityGroup = new ec2.SecurityGroup(this, 'AlbSecurityGroup', {
      vpc,
      description: 'Security group for N8N Application Load Balancer',
      allowAllOutbound: false,
    });

    // 配置ALB访问规则 - 支持IP限制
    if (config.allowedIps.length > 0) {
      // 如果配置了IP限制，只允许指定IP访问
      config.allowedIps.forEach((cidr) => {
        albSecurityGroup.addIngressRule(
          ec2.Peer.ipv4(cidr),
          ec2.Port.tcp(80),
          `Allow HTTP access from ${cidr}`
        );

        albSecurityGroup.addIngressRule(
          ec2.Peer.ipv4(cidr),
          ec2.Port.tcp(443),
          `Allow HTTPS access from ${cidr}`
        );
      });
    } else {
      // 如果没有配置IP限制，允许所有IP访问
      albSecurityGroup.addIngressRule(
        ec2.Peer.anyIpv4(),
        ec2.Port.tcp(80),
        'Allow HTTP access to ALB'
      );

      albSecurityGroup.addIngressRule(
        ec2.Peer.anyIpv4(),
        ec2.Port.tcp(443),
        'Allow HTTPS access to ALB'
      );
    }

    // 创建Application Load Balancer
    const alb = new elbv2.ApplicationLoadBalancer(this, 'N8nLoadBalancer', {
      vpc,
      internetFacing: true,
      securityGroup: albSecurityGroup,
      vpcSubnets: {
        subnetType: ec2.SubnetType.PUBLIC,
      },
    });

    // 5. 安全组配置和ECS Fargate集群

    // ECS安全组
    const ecsSecurityGroup = new ec2.SecurityGroup(this, 'EcsSecurityGroup', {
      vpc,
      description: 'Security group for N8N ECS Fargate tasks',
      allowAllOutbound: true,
    });

    // 允许ECS任务访问数据库
    dbSecurityGroup.addIngressRule(
      ecsSecurityGroup,
      ec2.Port.tcp(config.dbPort),
      'Allow ECS tasks to access Aurora PostgreSQL'
    );

    // 允许ECS任务访问EFS
    efsSecurityGroup.addIngressRule(
      ecsSecurityGroup,
      ec2.Port.tcp(2049),
      'Allow ECS tasks to access EFS'
    );

    // 允许ALB访问ECS任务
    ecsSecurityGroup.addIngressRule(
      albSecurityGroup,
      ec2.Port.tcp(config.n8nPort),
      'Allow ALB to access N8N containers'
    );

    // 允许ALB向ECS发送流量
    albSecurityGroup.addEgressRule(
      ecsSecurityGroup,
      ec2.Port.tcp(config.n8nPort),
      'Allow ALB to send traffic to ECS tasks'
    );

    // ECS集群
    const cluster = new ecs.Cluster(this, 'N8nEcsCluster', {
      vpc,
      clusterName: 'n8n-fargate-cluster',
      containerInsights: true,
    });

    // CloudWatch日志组
    const logGroup = new logs.LogGroup(this, 'N8nLogGroup', {
      logGroupName: '/aws/ecs/n8n',
      retention: logs.RetentionDays.ONE_WEEK,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    // ECS执行角色
    const executionRole = new iam.Role(this, 'N8nExecutionRole', {
      assumedBy: new iam.ServicePrincipal('ecs-tasks.amazonaws.com'),
      managedPolicies: [
        iam.ManagedPolicy.fromAwsManagedPolicyName('service-role/AmazonECSTaskExecutionRolePolicy'),
      ],
    });

    // 允许执行角色访问Secrets Manager
    executionRole.addToPolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: [
          'secretsmanager:GetSecretValue',
        ],
        resources: [dbSecret.secretArn],
      })
    );

    // ECS任务角色
    const taskRole = new iam.Role(this, 'N8nTaskRole', {
      assumedBy: new iam.ServicePrincipal('ecs-tasks.amazonaws.com'),
    });

    // n8n任务定义
    const taskDefinition = new ecs.FargateTaskDefinition(this, 'N8nTaskDefinition', {
      memoryLimitMiB: config.memory,
      cpu: config.cpu,
      executionRole,
      taskRole,
    });

    // 添加EFS卷
    taskDefinition.addVolume({
      name: 'n8n-data',
      efsVolumeConfiguration: {
        fileSystemId: fileSystem.fileSystemId,
        transitEncryption: 'ENABLED',
        authorizationConfig: {
          accessPointId: efsAccessPoint.accessPointId,
        },
      },
    });

    // n8n容器
    const n8nContainer = taskDefinition.addContainer('n8n', {
      image: ecs.ContainerImage.fromRegistry(config.n8nImage),
      logging: ecs.LogDrivers.awsLogs({
        streamPrefix: 'n8n',
        logGroup,
      }),
      environment: {
        DB_TYPE: 'postgresdb',
        DB_POSTGRESDB_DATABASE: config.dbName,
        DB_POSTGRESDB_HOST: dbCluster.clusterEndpoint.hostname,
        DB_POSTGRESDB_PORT: config.dbPort.toString(),
        DB_POSTGRESDB_USER: config.dbUsername,
        N8N_BASIC_AUTH_ACTIVE: 'true',
        N8N_BASIC_AUTH_USER: config.n8nAuthUser,
        N8N_BASIC_AUTH_PASSWORD: config.n8nAuthPassword,
        N8N_HOST: '0.0.0.0',
        N8N_PORT: config.n8nPort.toString(),
        N8N_PROTOCOL: 'http',
        N8N_SECURE_COOKIE: 'false',
        WEBHOOK_URL: config.enableSsl && config.domainName ? `https://${config.domainName}/` : `http://${alb.loadBalancerDnsName}/`,
        GENERIC_TIMEZONE: 'Asia/Shanghai',
      },
      secrets: {
        DB_POSTGRESDB_PASSWORD: ecs.Secret.fromSecretsManager(dbSecret, 'password'),
      },
    });

    // 容器端口映射
    n8nContainer.addPortMappings({
      containerPort: config.n8nPort,
      protocol: ecs.Protocol.TCP,
    });

    // 挂载EFS卷
    n8nContainer.addMountPoints({
      sourceVolume: 'n8n-data',
      containerPath: '/home/node/.n8n',
      readOnly: false,
    });

    // 创建ALB目标组
    const targetGroup = new elbv2.ApplicationTargetGroup(this, 'N8nTargetGroup', {
      vpc,
      port: config.n8nPort,
      protocol: elbv2.ApplicationProtocol.HTTP,
      targetType: elbv2.TargetType.IP,
      healthCheck: {
        enabled: true,
        healthyHttpCodes: '200,302',
        path: '/',
        protocol: elbv2.Protocol.HTTP,
        port: config.n8nPort.toString(),
        interval: cdk.Duration.seconds(30),
        timeout: cdk.Duration.seconds(5),
        healthyThresholdCount: 2,
        unhealthyThresholdCount: 3,
      },
    });

    // ECS服务
    const service = new ecs.FargateService(this, 'N8nFargateService', {
      cluster,
      taskDefinition,
      serviceName: 'n8n-service',
      desiredCount: config.desiredCount,
      assignPublicIp: false, // 不需要公网IP，通过ALB访问
      vpcSubnets: {
        subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS,
      },
      securityGroups: [ecsSecurityGroup],
      healthCheckGracePeriod: cdk.Duration.minutes(5),
    });

    // 将ECS服务添加到ALB目标组
    service.attachToApplicationTargetGroup(targetGroup);

    // 6. DNS和SSL证书配置 (如果启用)
    let hostedZone: route53.IHostedZone | undefined;
    let certificate: acm.ICertificate | undefined;
    let domainUrl: string;

    if (config.enableSsl && config.domainName && config.hostedZoneName) {
      // 查找既存的Route53 Hosted Zone
      hostedZone = route53.HostedZone.fromLookup(this, 'ExistingHostedZone', {
        domainName: config.hostedZoneName,
      });

      // 创建ACM证书
      certificate = new acm.Certificate(this, 'N8nSslCertificate', {
        domainName: config.domainName,
        validation: acm.CertificateValidation.fromDns(hostedZone),
      });

      // 创建Route53 A记录指向ALB
      new route53.ARecord(this, 'N8nAliasRecord', {
        zone: hostedZone,
        recordName: config.domainName.replace(`.${config.hostedZoneName}`, ''),
        target: route53.RecordTarget.fromAlias(new targets.LoadBalancerTarget(alb)),
      });

      domainUrl = `https://${config.domainName}`;
    } else {
      domainUrl = `http://${alb.loadBalancerDnsName}`;
    }

    // 创建ALB监听器
    const httpListener = alb.addListener('N8nHttpListener', {
      port: 80,
      protocol: elbv2.ApplicationProtocol.HTTP,
      defaultTargetGroups: [targetGroup],
    });

    // 如果启用SSL，添加HTTPS监听器并重定向HTTP到HTTPS
    if (config.enableSsl && certificate) {
      // HTTPS监听器
      alb.addListener('N8nHttpsListener', {
        port: 443,
        protocol: elbv2.ApplicationProtocol.HTTPS,
        certificates: [certificate],
        defaultTargetGroups: [targetGroup],
      });

      // 修改HTTP监听器为重定向到HTTPS
      httpListener.addAction('RedirectToHttps', {
        action: elbv2.ListenerAction.redirect({
          protocol: 'HTTPS',
          port: '443',
          permanent: true,
        }),
      });
    }

    // 为ECS集群和服务创建标签
    cdk.Tags.of(cluster).add('Name', 'N8N-ECS-Cluster');
    cdk.Tags.of(cluster).add('Environment', 'Development');
    cdk.Tags.of(cluster).add('Application', 'N8N');

    // 输出重要信息
    new cdk.CfnOutput(this, 'StackName', {
      value: this.stackName,
      description: 'N8N Stack Name',
    });

    new cdk.CfnOutput(this, 'VpcId', {
      value: vpc.vpcId,
      description: 'VPC ID',
    });

    new cdk.CfnOutput(this, 'VpcCidr', {
      value: vpc.vpcCidrBlock,
      description: 'VPC CIDR Block',
    });

    new cdk.CfnOutput(this, 'DatabaseClusterEndpoint', {
      value: dbCluster.clusterEndpoint.hostname,
      description: 'Aurora PostgreSQL Cluster Endpoint',
    });

    new cdk.CfnOutput(this, 'DatabaseClusterReadEndpoint', {
      value: dbCluster.clusterReadEndpoint.hostname,
      description: 'Aurora PostgreSQL Cluster Read Endpoint',
    });

    new cdk.CfnOutput(this, 'DatabaseSecretArn', {
      value: dbSecret.secretArn,
      description: 'Database Secret ARN',
    });

    new cdk.CfnOutput(this, 'EfsFileSystemId', {
      value: fileSystem.fileSystemId,
      description: 'EFS File System ID',
    });

    new cdk.CfnOutput(this, 'EfsAccessPointId', {
      value: efsAccessPoint.accessPointId,
      description: 'EFS Access Point ID',
    });

    new cdk.CfnOutput(this, 'EcsClusterName', {
      value: cluster.clusterName,
      description: 'ECS Cluster Name',
    });

    new cdk.CfnOutput(this, 'EcsServiceName', {
      value: service.serviceName,
      description: 'ECS Service Name',
    });

    new cdk.CfnOutput(this, 'LogGroupName', {
      value: logGroup.logGroupName,
      description: 'CloudWatch Log Group Name',
    });

    new cdk.CfnOutput(this, 'LoadBalancerDnsName', {
      value: alb.loadBalancerDnsName,
      description: 'Application Load Balancer DNS Name',
    });

    new cdk.CfnOutput(this, 'N8nAccessUrl', {
      value: domainUrl,
      description: 'N8N Access URL',
    });

    new cdk.CfnOutput(this, 'N8nAccessInstructions', {
      value: `Access N8N at: ${domainUrl} with username '${config.n8nAuthUser}' and password '${config.n8nAuthPassword}'`,
      description: 'Instructions to access N8N',
    });

    // SSL相关输出
    if (config.enableSsl && config.domainName && hostedZone && certificate) {
      new cdk.CfnOutput(this, 'DomainName', {
        value: config.domainName,
        description: 'Custom domain name for N8N',
      });

      new cdk.CfnOutput(this, 'HostedZoneName', {
        value: config.hostedZoneName!,
        description: 'Route53 Hosted Zone name',
      });

      new cdk.CfnOutput(this, 'CertificateArn', {
        value: certificate.certificateArn,
        description: 'ACM Certificate ARN',
      });

      new cdk.CfnOutput(this, 'SslStatus', {
        value: 'Enabled - HTTP traffic will be redirected to HTTPS',
        description: 'SSL configuration status',
      });
    } else {
      new cdk.CfnOutput(this, 'SslStatus', {
        value: 'Disabled - Using HTTP only. Set ENABLE_SSL=true in .env to enable HTTPS',
        description: 'SSL configuration status',
      });
    }

    // IP访问限制输出
    if (config.allowedIps.length > 0) {
      new cdk.CfnOutput(this, 'IpRestrictionStatus', {
        value: `Enabled - Access restricted to: ${config.allowedIps.join(', ')}`,
        description: 'IP access restriction status',
      });

      new cdk.CfnOutput(this, 'AllowedIpsList', {
        value: config.allowedIps.join(', '),
        description: 'List of allowed IP addresses/CIDR blocks',
      });
    } else {
      new cdk.CfnOutput(this, 'IpRestrictionStatus', {
        value: 'Disabled - Access allowed from anywhere. Set ALLOWED_IPS in .env to restrict access',
        description: 'IP access restriction status',
      });
    }

    // 综合访问信息输出
    const accessInfo = [
      `URL: ${domainUrl}`,
      `Username: ${config.n8nAuthUser}`,
      `Password: ${config.n8nAuthPassword}`,
      config.enableSsl && config.domainName ? 'SSL: Enabled (HTTPS)' : 'SSL: Disabled (HTTP)',
      config.allowedIps.length > 0 ? `IP Restriction: Enabled (${config.allowedIps.length} IP(s))` : 'IP Restriction: Disabled'
    ].join(' | ');

    new cdk.CfnOutput(this, 'N8nCompleteAccessInfo', {
      value: accessInfo,
      description: 'Complete N8N access information',
    });
  }
}
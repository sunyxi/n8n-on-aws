# N8N AWS 部署方案

基于AWS ECS Fargate和Aurora PostgreSQL的N8N自动化平台部署解决方案。

## 架构概览

此方案使用以下AWS服务：

- **Amazon VPC**: 网络隔离和安全
- **Application Load Balancer (ALB)**: 负载均衡和外部访问
- **Amazon ECS Fargate**: 无服务器容器运行平台
- **Amazon Aurora PostgreSQL Serverless v2**: 高性能数据库
- **Amazon EFS**: 持久化文件存储
- **AWS Secrets Manager**: 数据库凭证管理
- **Amazon CloudWatch**: 日志和监控
- **AWS Certificate Manager (ACM)**: SSL/TLS证书管理
- **Amazon Route 53**: DNS管理和域名解析

### 架构特点

- **高可用性**: 跨两个可用区部署，支持自动故障转移
- **安全隔离**: 私有子网运行应用，公有子网仅用于负载均衡器
- **负载均衡**: ALB自动分发流量，支持健康检查
- **持久存储**: EFS提供共享文件系统，数据持久化
- **监控日志**: CloudWatch集中日志管理和性能监控
- **SSL/HTTPS**: 自动申请和管理SSL证书，支持HTTPS访问
- **自定义域名**: 支持Route53自定义域名配置

## 先决条件

1. AWS CLI 配置完成
2. Node.js 18+ 和 npm
3. AWS CDK CLI 安装

```bash
npm install -g aws-cdk
```

## 快速开始

### 1. 安装依赖

```bash
npm install
```

### 2. 配置环境变量

#### 基本配置 (可选)

```bash
export AWS_ACCOUNT_ID=123456789012
export AWS_REGION=us-east-1
```

#### 自定义域名、SSL和IP限制配置 (可选)

如需使用自定义域名、HTTPS或IP访问限制，请配置.env文件：

```bash
# 复制示例配置文件
cp .env.example .env

# 编辑.env文件，取消注释并配置以下变量：
# DOMAIN_NAME=n8n.yourdomain.com
# HOSTED_ZONE_NAME=yourdomain.com
# ENABLE_SSL=true
# ALLOWED_IPS=your.ip.address/32,another.ip/24
```

**配置说明**:

- **自定义域名**: 使用前请确保在Route53中已配置相应的Hosted Zone
- **IP限制**: 支持单个IP (如 203.0.113.1/32) 或IP段 (如 203.0.113.0/24)
- **多IP配置**: 用逗号分隔多个IP地址或CIDR块

### 3. CDK Bootstrap (首次使用CDK的账户需要)

```bash
cdk bootstrap
```

### 4. 部署

```bash
# 查看即将创建的资源
npm run synth

# 部署到AWS
npm run deploy
```

**自定义域名部署说明**：

- 如果配置了自定义域名，部署过程中会自动创建ACM证书
- 证书验证需要几分钟时间，CDK会等待验证完成
- 部署完成后可通过自定义域名访问（HTTPS）

### 5. 访问N8N

#### 基本访问方式

部署完成后，通过以下方式访问N8N：

1. 查看部署输出获取访问URL：

   ```bash
   aws cloudformation describe-stacks --stack-name N8nStack --query 'Stacks[0].Outputs'
   ```

2. 查找并访问 `N8nAccessUrl` 输出项中的URL：
   - **无自定义域名**: `http://[ALB-DNS-NAME]`
   - **有自定义域名**: `https://[YOUR-DOMAIN]`

3. 使用以下凭证登录：
   - **用户名**: `admin` (可通过.env文件的N8N_BASIC_AUTH_USER配置)
   - **密码**: `changeme123` (可通过.env文件的N8N_BASIC_AUTH_PASSWORD配置)

#### 自定义域名访问

如果配置了自定义域名和SSL：

- **访问地址**: `https://your-domain.com`
- **安全连接**: 自动SSL/TLS加密
- **HTTP重定向**: HTTP请求自动重定向到HTTPS

#### IP访问限制

如果配置了IP限制：

- **限制访问**: 只有配置的IP地址可以访问N8N
- **安全增强**: 防止未授权IP访问
- **灵活配置**: 支持单个IP或IP段配置

**获取当前IP地址**:

```bash
# 获取当前公网IP
curl ifconfig.me
# 或
curl ipinfo.io/ip
```

## 更新Stack

### 查看变更

在部署前，可以查看即将进行的更改：

```bash
# 查看与当前部署的差异
npm run diff
# 或者
cdk diff
```

### 更新部署

修改代码后更新现有部署：

```bash
# 方法1: 使用npm脚本
npm run deploy

# 方法2: 直接使用CDK
cdk deploy

# 方法3: 跳过安全确认（生产环境需谨慎）
cdk deploy --require-approval never
```

### 更新策略

- **配置更改**: 修改 `.env` 文件或 `lib/n8n-stack.ts` 中的 `config` 对象
- **资源更改**: 直接修改CDK代码
- **环境变量**: 更新容器的 `environment` 配置或.env文件
- **安全组规则**: 自动应用新的安全组配置
- **域名和SSL**: 更新.env文件中的DNS配置后重新部署

### Makefile命令

为了方便操作，可以使用提供的Makefile命令：

```bash
# 查看所有可用命令
make help

# 常用命令
make deploy      # 构建并部署
make diff        # 查看变更
make logs        # 查看实时日志
make destroy     # 销毁资源
```

### 滚动更新

ECS Fargate支持滚动更新，更新过程中：

- 新任务启动后，旧任务才会停止
- 确保服务持续可用
- ALB自动处理健康检查和流量切换

## 成本优化

此部署方案已进行成本优化：

- Aurora Serverless v2 最小配置 (0.5-1 ACU)
- Fargate 最小配置 (0.5 vCPU, 1GB RAM)
- EFS 使用生命周期策略自动转移到IA存储类
- CloudWatch日志保留期限制为1周

预估月费用：$60-90 USD (取决于使用情况，包含ALB费用)

## 配置选项

### 环境变量配置

所有配置项都可以通过.env文件进行自定义：

#### AWS配置

- `AWS_ACCOUNT_ID`: AWS账户ID
- `AWS_REGION`: AWS区域

#### N8N应用配置

- `N8N_BASIC_AUTH_USER`: 登录用户名 (默认: admin)
- `N8N_BASIC_AUTH_PASSWORD`: 登录密码 (默认: changeme123)
- `N8N_IMAGE`: N8N Docker镜像 (默认: n8nio/n8n:latest)
- `N8N_PORT`: N8N端口 (默认: 5678)

#### 基础设施配置

- `FARGATE_CPU`: Fargate CPU单位 (默认: 512)
- `FARGATE_MEMORY`: Fargate内存MB (默认: 1024)
- `DESIRED_COUNT`: ECS服务实例数 (默认: 1)
- `VPC_CIDR`: VPC网络范围 (默认: 10.0.0.0/16)

#### DNS和SSL配置

- `DOMAIN_NAME`: 自定义域名 (如: n8n.example.com)
- `HOSTED_ZONE_NAME`: Route53托管区域 (如: example.com)
- `ENABLE_SSL`: 启用SSL (true/false)

#### IP访问限制配置

- `ALLOWED_IPS`: 允许访问的IP地址/CIDR块列表 (逗号分隔，如: 203.0.113.0/24,198.51.100.0/24)

## 生产环境配置建议

对于生产环境，建议进行以下修改：

1. **启用删除保护**
   - 修改 `deletionProtection: true` (Aurora)
   - 修改 `removalPolicy: cdk.RemovalPolicy.RETAIN` (EFS, Secrets)

2. **SSL/HTTPS配置** ✅ **(已支持)**
   - 在.env文件中配置自定义域名和SSL
   - 自动申请ACM证书和DNS验证
   - 自动配置Route53 A记录

3. **增强安全性** ✅ **(部分已支持)**
   - 配置IP访问限制 (已支持)
   - 修改默认登录凭证 (已支持)
   - 使用AWS WAF (可选)
   - 启用VPC Flow Logs (可选)

4. **监控和告警**
   - 设置CloudWatch告警
   - 配置SNS通知

## 清理资源

```bash
npm run destroy
```

## 故障排除

### 常见问题

1. **部署失败**: 检查AWS凭证和权限
2. **无法访问**: 确认安全组配置和ECS任务状态
3. **数据库连接失败**: 检查安全组规则和数据库状态

### 查看日志

```bash
# 查看ECS任务日志
aws logs tail /aws/ecs/n8n --follow
```

## 文件结构

```plaintext
.
├── bin/
│   └── n8n-app.ts          # CDK应用入口 (包含.env加载)
├── lib/
│   └── n8n-stack.ts        # 主要的CDK栈定义 (包含DNS/SSL配置)
├── .env                     # 环境变量配置文件 (需自行创建)
├── .env.example             # 环境变量配置示例
├── package.json             # 项目配置 (包含dotenv依赖)
├── tsconfig.json           # TypeScript配置
├── cdk.json                # CDK配置
└── README.md               # 本文档
```

## 使用示例

### 基本部署 (HTTP访问)

```bash
npm install
npm run deploy
# 通过ALB地址访问: http://xxx.elb.amazonaws.com
```

### 自定义域名部署 (HTTPS访问)

```bash
# 1. 配置.env文件
cp .env.example .env
# 编辑.env文件配置域名

# 2. 部署
npm install
npm run deploy
# 通过自定义域名访问: https://n8n.yourdomain.com
```

### IP限制部署 (安全访问)

```bash
# 1. 获取当前IP
curl ifconfig.me

# 2. 配置.env文件
cp .env.example .env
# 编辑.env文件设置: ALLOWED_IPS=your.ip.address/32

# 3. 部署
npm install
npm run deploy
# 只有指定IP可以访问
```

## 许可证

Apache License 2.0

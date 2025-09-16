#!/usr/bin/env node
import 'source-map-support/register';
import * as dotenv from 'dotenv';
import * as cdk from 'aws-cdk-lib';
import { N8nStack } from '../lib/n8n-stack';

// 加载.env文件
dotenv.config();

const app = new cdk.App();

// 获取环境配置
const account = process.env.CDK_DEFAULT_ACCOUNT || process.env.AWS_ACCOUNT_ID;
const region = process.env.CDK_DEFAULT_REGION || process.env.AWS_REGION || 'us-east-1';

// 创建N8n堆栈
new N8nStack(app, 'N8nStack', {
  env: {
    account: account,
    region: region,
  },
  description: 'N8N deployment on AWS using ECS Fargate and Aurora/RDS',
});
#!/bin/bash

# N8N AWS Deployment Script
set -e

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
BLUE='\033[0;34m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

echo -e "${BLUE}🚀 N8N AWS Deployment Script${NC}"
echo "================================="

# Check prerequisites
echo -e "${YELLOW}Checking prerequisites...${NC}"

# Check Node.js
if ! command -v node &> /dev/null; then
    echo -e "${RED}❌ Node.js is not installed${NC}"
    exit 1
fi

# Check npm
if ! command -v npm &> /dev/null; then
    echo -e "${RED}❌ npm is not installed${NC}"
    exit 1
fi

# Check AWS CLI
if ! command -v aws &> /dev/null; then
    echo -e "${RED}❌ AWS CLI is not installed${NC}"
    exit 1
fi

# Check CDK
if ! command -v cdk &> /dev/null; then
    echo -e "${YELLOW}⚠️  AWS CDK is not installed. Installing...${NC}"
    npm install -g aws-cdk
fi

echo -e "${GREEN}✅ All prerequisites met${NC}"

# Install dependencies
echo -e "${YELLOW}Installing dependencies...${NC}"
npm install

# Build TypeScript
echo -e "${YELLOW}Building TypeScript...${NC}"
npm run build

# Check if CDK is bootstrapped
echo -e "${YELLOW}Checking CDK bootstrap...${NC}"
if ! aws cloudformation describe-stacks --stack-name CDKToolkit &> /dev/null; then
    echo -e "${YELLOW}CDK not bootstrapped. Running bootstrap...${NC}"
    cdk bootstrap
else
    echo -e "${GREEN}✅ CDK already bootstrapped${NC}"
fi

# Show what will be deployed
echo -e "${YELLOW}Synthesizing CloudFormation template...${NC}"
cdk synth

# Ask for confirmation
echo -e "${BLUE}Ready to deploy N8N to AWS.${NC}"
echo -e "${YELLOW}This will create the following resources:${NC}"
echo "- VPC with public and private subnets"
echo "- Aurora PostgreSQL Serverless v2 database"
echo "- EFS file system"
echo "- ECS Fargate cluster and service"
echo "- Security groups and IAM roles"
echo ""
echo -e "${YELLOW}Estimated cost: $50-80/month${NC}"
echo ""

read -p "Continue with deployment? (y/N): " -n 1 -r
echo ""

if [[ $REPLY =~ ^[Yy]$ ]]; then
    echo -e "${YELLOW}Deploying to AWS...${NC}"
    cdk deploy --require-approval never

    if [ $? -eq 0 ]; then
        echo ""
        echo -e "${GREEN}🎉 Deployment completed successfully!${NC}"
        echo ""
        echo -e "${BLUE}Next steps:${NC}"
        echo "1. Go to the AWS ECS Console"
        echo "2. Find your running N8N task and note its public IP"
        echo "3. Access N8N at: http://[TASK-PUBLIC-IP]:5678"
        echo "4. Login with username 'admin' and password 'changeme123'"
        echo ""
        echo -e "${YELLOW}To view logs: make logs${NC}"
        echo -e "${YELLOW}To destroy resources: make destroy${NC}"
    else
        echo -e "${RED}❌ Deployment failed${NC}"
        exit 1
    fi
else
    echo -e "${YELLOW}Deployment cancelled${NC}"
fi
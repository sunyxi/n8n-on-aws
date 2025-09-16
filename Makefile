# N8N AWS Deployment Makefile

.PHONY: help install build synth diff deploy destroy logs clean

# Default target
help:
	@echo "N8N AWS Deployment Commands:"
	@echo "  install    - Install dependencies"
	@echo "  build      - Build TypeScript"
	@echo "  synth      - Synthesize CDK template"
	@echo "  diff       - Show diff with deployed stack"
	@echo "  deploy     - Deploy to AWS"
	@echo "  destroy    - Destroy AWS resources"
	@echo "  logs       - Tail ECS logs"
	@echo "  clean      - Clean build artifacts"
	@echo "  bootstrap  - Bootstrap CDK (run once per account/region)"

install:
	npm install

build:
	npm run build

synth: build
	cdk synth

diff: build
	cdk diff

deploy: build
	cdk deploy --require-approval never

destroy:
	cdk destroy --require-approval never

logs:
	aws logs tail /aws/ecs/n8n --follow

bootstrap:
	cdk bootstrap

clean:
	rm -rf cdk.out
	rm -rf node_modules
	rm -rf *.js *.d.ts
	rm -rf bin/*.js bin/*.d.ts
	rm -rf lib/*.js lib/*.d.ts

# Quick deployment (install + deploy)
quick-deploy: install deploy

# Full cleanup (destroy + clean)
full-clean: destroy clean
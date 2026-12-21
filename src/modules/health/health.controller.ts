import { Controller, Get } from '@nestjs/common';
import { Public } from '@nestjs/authentication';
import { HealthCheck, HealthCheckService, SequelizeHealthIndicator } from '@nestjs/terminus';
import { SkipThrottle } from '@nestjs/throttler';
import { DependencyHealthIndicator } from './dependency-health.indicator.js';

@Public()
@SkipThrottle({ default: true, account: true })
@Controller('health')
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly database: SequelizeHealthIndicator,
    private readonly dependencies: DependencyHealthIndicator,
  ) {}

  /** Liveness: the process answers. Touches nothing, so an outage elsewhere never restarts it. */
  @Get()
  check() {
    return { status: 'ok' };
  }

  /** Readiness: everything a request needs is reachable. Answers 503 otherwise. */
  @Get('ready')
  @HealthCheck()
  ready() {
    return this.health.check([
      () => this.database.pingCheck('database', { timeout: 2000 }),
      () => this.dependencies.redisCheck(),
      () => this.dependencies.storageCheck(),
    ]);
  }
}

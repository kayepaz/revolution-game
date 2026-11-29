// Stand-in for the `cloudflare:workers` module in tests.
export class DurableObject {
  constructor(ctx, env) { this.ctx = ctx; this.env = env; }
}

import { DurableObject } from 'cloudflare:workers';
import probe, { checkRequest, type Env } from './index.ts';

// Used for the local comparison and the E4 trial. No storage or cached images.
export class ImageProbe extends DurableObject<Env> {
  async fetch(request: Request) {
    const response = await probe.fetch(request, this.env);
    response.headers.set('X-Probe-Processor', 'object');
    return response;
  }
}

export default {
  async fetch(request: Request, env: Env & { PROCESSOR: DurableObjectNamespace }) {
    const target = checkRequest(request, env);
    if (target instanceof Response) return target;
    try {
      // Forward the stream unopened. The object repeats authentication and
      // performs the same size, input, transform and output checks as the Worker.
      return await env.PROCESSOR.getByName('single-photo').fetch(request);
    } catch {
      return new Response(null, { status: 502, headers: {
        'Cache-Control': 'private, no-store', 'X-Probe-Block': 'processor',
      } });
    }
  },
};

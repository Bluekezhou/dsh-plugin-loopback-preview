import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import proxy from './proxy.cjs';

export default class LoopbackPreview extends TypertRemoteService {
  static inject = ['typertGateway'];

  constructor(ctx, config) {
    super(ctx, 'loopbackPreview');
    this.readResource = proxy.createReader(config?.allowedPorts);
    Remote(LoopbackPreview.prototype.get, {kind:'method', name:'get', static:false, private:false,
      addInitializer: init => init.call(this)});
  }

  // Only this method is reachable over the authenticated DSH RPC carrier. Its
  // signal is injected by the gateway; clients cannot supply headers or verbs.
  async get(url, signal) {
    if (this.ctx.invocation?.peer?.principal?.kind !== 'owner') {
      throw new RemoteError('remote-access/denied', 'Loopback preview requires the owner.',
        {action:'loopbackPreview/get', reason:'owner-only'});
    }
    try { return await this.readResource(url, signal); }
    catch (error) { throw new RemoteError('loopback-preview/read', error.message, {}); }
  }
}

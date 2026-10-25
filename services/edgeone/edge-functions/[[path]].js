import { relay } from '../src/relay.mjs';
import { releaseDownload } from '../src/downloads.mjs';

export async function onRequest(context) {
  const download=await releaseDownload(context);
  return download||relay(context.request);
}

export default onRequest;

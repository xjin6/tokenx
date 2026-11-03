// Bounded JSON transport for the licensing entry, independent of model routing.
// Select a verified TLS route BEFORE sending a body. Single-use proofs must
// never be transparently replayed after an uncertain HTTP response.
function createServiceTransport({ directConnect, proxyConnect, request,
  connectTimeoutMs = 8000, timeoutMs = 40000 }) {
  return function send(options, body, maxResponseBytes = 32768) {
    return new Promise((resolve, reject) => {
      let settled = false, socket, outgoing, incoming;
      const finish = (error, value) => {
        if (settled) return;
        settled = true; clearTimeout(timer);
        if (error) { reject(error); outgoing?.destroy(); incoming?.destroy(); socket?.destroy(); }
        else { resolve(value); socket?.destroy(); }
      };
      const timer = setTimeout(() => finish(Object.assign(Error('verification_timeout'), { code: 'verification_timeout' })), timeoutMs);
      (async () => {
        // The public entry is reachable directly. A stale local VPN proxy or a
        // route previously discovered for models must not hijack activation.
        // Existing proxy discovery is available only if direct TLS fails.
        try { socket = await directConnect(options.hostname, connectTimeoutMs); }
        catch (error) {
          if (settled) return;
          if (!proxyConnect) throw error;
          socket = await proxyConnect(options.hostname, connectTimeoutMs);
          if (!socket) throw error;
        }
        if (settled) { socket.destroy(); return; }
        socket.setKeepAlive?.(true, 15000);
        socket.setTimeout?.(0);
        outgoing = request({ ...options, port: options.port || 443, servername: options.hostname,
          // Use exactly the TLS socket selected above, never the global pool.
          agent: undefined, createConnection: () => socket,
          headers: { ...options.headers, Connection: 'close' } }, response => {
          incoming = response;
          if (settled) { response.destroy(); return; }
          const chunks = []; let size = 0;
          response.on('data', chunk => {
            size += chunk.length;
            if (size > maxResponseBytes) return finish(Error('response_too_large'));
            chunks.push(chunk);
          });
          response.on('error', error => finish(error));
          response.on('aborted', () => finish(Error('response_interrupted')));
          response.on('end', () => {
            try { finish(null, { status: response.statusCode, body: JSON.parse(Buffer.concat(chunks).toString()) }); }
            catch { finish(Error('invalid_service_response')); }
          });
        });
        outgoing.on('error', error => finish(error));
        if (settled) { outgoing.destroy(); return; }
        outgoing.end(body);
      })().catch(error => finish(error));
    });
  };
}

module.exports = { createServiceTransport };

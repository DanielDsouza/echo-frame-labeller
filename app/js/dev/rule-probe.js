// Used by the self-test only. Runs as a background worker: tries to reach the address it is
// sent and answers whether the browser's security rule stopped it.
let stopped = false;
self.addEventListener('securitypolicyviolation', () => {
  stopped = true;
});
self.onmessage = async (e) => {
  try {
    await fetch(e.data, { mode: 'no-cors', cache: 'no-store' });
  } catch {
    /* stopped by the rule, or the address leads nowhere */
  }
  await new Promise((done) => setTimeout(done, 60)); // the rule's report arrives just after
  self.postMessage({ stopped });
};

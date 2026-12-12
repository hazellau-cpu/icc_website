function createWorkspaceEditorLease({ now = Date.now, timeoutMs = 5 * 60 * 1000 } = {}) {
  let lease = null;

  function begin(actor, token) {
    if (typeof actor !== 'string' || !actor || typeof token !== 'string'
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(token)) {
      return null;
    }
    if (lease && lease.active === 0 && lease.expiresAt <= now()) lease = null;
    if (lease && (lease.actor !== actor || lease.token !== token)) return null;
    if (!lease) lease = { actor, token, active: 0, expiresAt: 0, releaseWhenFinished: false };
    const current = lease;
    current.releaseWhenFinished = false;
    current.active += 1;
    current.expiresAt = now() + timeoutMs;
    let finished = false;
    return () => {
      if (finished) return;
      finished = true;
      current.active -= 1;
      current.expiresAt = now() + timeoutMs;
      if (current.active === 0 && current.releaseWhenFinished && lease === current) lease = null;
    };
  }

  function release(actor, token) {
    if (!lease || lease.actor !== actor || lease.token !== token) return false;
    if (lease.active) lease.releaseWhenFinished = true;
    else lease = null;
    return true;
  }

  return { begin, release };
}

module.exports = { createWorkspaceEditorLease };

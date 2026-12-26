// Vervangt supabase-js in de browsertest: praat met server.js, die de echte databasefuncties aanroept.
// Realtime is nagebootst: elke seconde opnieuw laden (sneller hertekent het scherm onder de tik van de test vandaan).
(() => {
  const post = (pad, body) => fetch(pad, { method: 'POST', body: JSON.stringify(body) }).then((r) => r.json());
  function createClient() {
    let uid = localStorage.getItem('nep.uid');
    const sessie = () => ({ user: { id: uid } });
    return {
      auth: {
        async getSession() { return { data: { session: uid ? sessie() : null } }; },
        async signInAnonymously() { uid = crypto.randomUUID(); localStorage.setItem('nep.uid', uid); return { data: { session: sessie(), user: sessie().user } }; },
        onAuthStateChange() { return { data: { subscription: { unsubscribe() {} } } }; },
      },
      rpc: (fn, args) => post('/rpc', { fn, args, uid }),
      from(tabel) {
        const v = { tabel, eq: [], order: null, een: false, uid };
        const q = {
          select: () => q,
          eq(k, w) { v.eq.push([k, w]); return q; },
          order(k) { v.order = k; return q; },
          maybeSingle() { v.een = true; return q; },
          then: (ok, fout) => post('/select', v).then(ok, fout),
        };
        return q;
      },
      channel() {
        const k = { bij: null, on(_t, _f, cb) { k.bij = cb; return k; }, subscribe(cb) { cb?.('SUBSCRIBED'); k.klok = setInterval(() => k.bij?.(), 1000); return k; } };
        return k;
      },
      removeChannel(k) { clearInterval(k?.klok); },
    };
  }
  window.__supabaseMock = { createClient };
})();

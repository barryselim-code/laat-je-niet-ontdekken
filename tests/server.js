// Testserver: serveert de app en speelt Supabase na op de lokale testdatabase (functies en RLS zijn echt).
const http = require('http'), fs = require('fs'), path = require('path'), { spawn } = require('child_process');
const WORTEL = path.resolve(__dirname, '..'), DB = process.env.BETRAPT_TESTDB || 'betrapt_test';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

const tekst = (v) => `'${String(v).replace(/'/g, "''")}'`;
const lit = (v) => (v == null ? 'null' : typeof v === 'boolean' || typeof v === 'number' ? String(v)
  : Array.isArray(v) ? tekst(`{${v.map((x) => JSON.stringify(String(x))).join(',')}}`) : typeof v === 'object' ? `${tekst(JSON.stringify(v))}::jsonb` : tekst(v));
const naam = (n) => { if (!/^[a-z_]+$/.test(n)) throw new Error('ongeldige naam ' + n); return n; };

function psql(sql) {
  return new Promise((klaar) => {
    const p = spawn('psql', ['-d', DB, '-AtqX', '-v', 'ON_ERROR_STOP=1']);
    let uit = '', fout = '';
    p.stdout.on('data', (d) => { uit += d; }); p.stderr.on('data', (d) => { fout += d; });
    p.on('close', (code) => klaar(code ? { error: { message: fout.replace(/^.*?ERROR:\s*/s, '').split('\n')[0] } } : { uit: uit.trim() }));
    p.stdin.end(sql);
  });
}
const alsSpeler = (uid, sql) => psql(`set role authenticated;\nselect set_config('request.jwt.claims', ${tekst(uid ? JSON.stringify({ sub: uid }) : '')}, false) \\g /dev/null\n${sql};\n`);

async function rpc({ fn, args, uid }) {
  const lijst = Object.entries(args || {}).filter(([, v]) => v !== undefined).map(([k, v]) => `${naam(k)} => ${lit(v)}`).join(', ');
  const r = await alsSpeler(uid, `select to_json(x) from public.${naam(fn)}(${lijst}) x`);
  return r.error ? { data: null, ...r } : { data: r.uit ? JSON.parse(r.uit) : null, error: null };
}
async function select({ tabel, eq, order, een, uid }) {
  const waar = eq.map(([k, v]) => `${naam(k)} = ${lit(v)}`).join(' and ') || 'true';
  const r = await alsSpeler(uid, `select coalesce(json_agg(t${order ? ` order by t.${naam(order)}` : ''}), '[]') from public.${naam(tabel)} t where ${waar}`);
  if (r.error) return { data: null, ...r };
  const rijen = JSON.parse(r.uit);
  return { data: een ? rijen[0] ?? null : rijen, error: null };
}

function start(poort = 0) {
  const server = http.createServer(async (req, res) => {
    try {
      if (req.method === 'POST') {
        let body = ''; for await (const c of req) body += c;
        const uit = await (req.url === '/rpc' ? rpc : select)(JSON.parse(body));
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(uit)); return;
      }
      const pad = path.join(WORTEL, decodeURIComponent(req.url.split('?')[0]).replace(/\/$/, '/index.html'));
      if (!pad.startsWith(WORTEL + path.sep) || !fs.existsSync(pad)) { res.writeHead(404).end(); return; }
      res.writeHead(200, { 'content-type': TYPES[path.extname(pad)] || 'application/octet-stream' });
      fs.createReadStream(pad).pipe(res);
    } catch (e) { res.writeHead(500).end(String(e)); }
  });
  return new Promise((ok) => server.listen(poort, '127.0.0.1', () => ok({ server, url: `http://localhost:${server.address().port}/` })));
}
module.exports = { start, psql };
if (require.main === module) start(8787).then(({ url }) => console.log('Testserver op ' + url));

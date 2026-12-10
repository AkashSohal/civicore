import http from 'node:http';

type Row = Record<string, unknown>;

/**
 * Lightweight in-process Supabase PostgREST + Storage HTTP test double
 * matching the tables and columns in supabase_schema.sql.
 */
export function createMockSupabaseServer() {
  const tables: Record<string, Row[]> = {
    users: [],
    main_issues: [],
    complaints: [],
    issue_complaint_links: [],
    duplicate_matches: [],
    issue_updates: [],
  };
  const seq: Record<string, number> = {
    users: 1,
    main_issues: 1,
    complaints: 1,
    issue_complaint_links: 1,
    duplicate_matches: 1,
    issue_updates: 1,
  };
  const buckets = new Set<string>();
  const storageObjects = new Map<string, { data: Buffer; contentType: string }>();

  function parseFilters(searchParams: URLSearchParams): Array<(row: Row) => boolean> {
    const preds: Array<(row: Row) => boolean> = [];
    for (const [key, rawVal] of searchParams.entries()) {
      if (['select', 'order', 'limit', 'offset'].includes(key)) continue;
      if (rawVal.startsWith('eq.')) {
        const expected = rawVal.slice(3);
        preds.push((r) => String(r[key] ?? '') === expected);
      } else if (rawVal.startsWith('neq.')) {
        const expected = rawVal.slice(4);
        preds.push((r) => String(r[key] ?? '') !== expected);
      } else if (rawVal.startsWith('like.')) {
        const pattern = rawVal.slice(5).replace(/%/g, '.*');
        const re = new RegExp(`^${pattern}$`);
        preds.push((r) => re.test(String(r[key] ?? '')));
      } else if (rawVal.startsWith('in.(') && rawVal.endsWith(')')) {
        const inner = rawVal.slice(4, -1);
        const vals = new Set(
          inner.split(',').map((s) => s.trim().replace(/^"(.*)"$/, '$1'))
        );
        preds.push((r) => vals.has(String(r[key] ?? '')));
      }
    }
    return preds;
  }

  function applyOrderAndLimit(rows: Row[], searchParams: URLSearchParams): Row[] {
    const out = [...rows];
    const orders = searchParams.getAll('order');
    if (orders.length > 0) {
      out.sort((a, b) => {
        for (const ord of orders) {
          for (const part of ord.split(',')) {
            const [col, dir] = part.split('.');
            const desc = dir === 'desc';
            const av = a[col];
            const bv = b[col];
            let cmp = 0;
            if (typeof av === 'number' && typeof bv === 'number') {
              cmp = av - bv;
            } else {
              cmp = String(av ?? '').localeCompare(String(bv ?? ''));
            }
            if (cmp !== 0) return desc ? -cmp : cmp;
          }
        }
        return 0;
      });
    }
    const limit = searchParams.get('limit');
    if (limit) {
      const n = parseInt(limit, 10);
      if (Number.isFinite(n)) return out.slice(0, n);
    }
    return out;
  }

  function projectRow(row: Row, selectParam: string | null): Row {
    if (!selectParam || selectParam === '*') return { ...row };
    const cols = selectParam.split(',').map((c) => c.trim()).filter(Boolean);
    const out: Row = {};
    for (const c of cols) out[c] = row[c] ?? null;
    return out;
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
    req.on('end', () => {
      const bodyBuf = Buffer.concat(chunks);
      const bodyStr = bodyBuf.toString('utf8');

      // Storage endpoints
      if (url.pathname.startsWith('/storage/v1/')) {
        const sub = url.pathname.slice('/storage/v1'.length);
        res.setHeader('content-type', 'application/json');

        if (sub === '/bucket' && req.method === 'POST') {
          const parsed = JSON.parse(bodyStr || '{}');
          const name = String(parsed.name || parsed.id || '');
          buckets.add(name);
          res.statusCode = 200;
          res.end(JSON.stringify({ name }));
          return;
        }
        if (sub.startsWith('/bucket/') && req.method === 'GET') {
          const name = decodeURIComponent(sub.slice('/bucket/'.length));
          if (!buckets.has(name)) {
            res.statusCode = 404;
            res.end(JSON.stringify({ statusCode: '404', error: 'Bucket not found', message: 'Bucket not found' }));
            return;
          }
          res.statusCode = 200;
          res.end(JSON.stringify({ id: name, name, public: false }));
          return;
        }
        if (sub.startsWith('/object/sign/') && req.method === 'POST') {
          const objPath = decodeURIComponent(sub.slice('/object/sign/'.length));
          res.statusCode = 200;
          res.end(
            JSON.stringify({
              signedURL: `/object/sign/${objPath}?token=mock-signed-token`,
            })
          );
          return;
        }
        if (sub.startsWith('/object/') && (req.method === 'POST' || req.method === 'PUT')) {
          const objPath = decodeURIComponent(sub.slice('/object/'.length));
          storageObjects.set(objPath, {
            data: bodyBuf,
            contentType: String(req.headers['content-type'] || 'application/octet-stream'),
          });
          res.statusCode = 200;
          res.end(JSON.stringify({ Key: objPath }));
          return;
        }
        res.statusCode = 404;
        res.end(JSON.stringify({ error: 'Not found' }));
        return;
      }

      // PostgREST endpoints (/rest/v1/<table>)
      if (url.pathname.startsWith('/rest/v1/')) {
        const table = url.pathname.slice('/rest/v1/'.length);
        const rows = tables[table];
        if (!rows) {
          res.statusCode = 404;
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ message: `Table ${table} not found` }));
          return;
        }

        const prefer = String(req.headers['prefer'] || '');
        const preds = parseFilters(url.searchParams);
        const matches = (r: Row) => preds.every((p) => p(r));

        res.setHeader('content-type', 'application/json');

        if (req.method === 'GET' || req.method === 'HEAD') {
          const filtered = rows.filter(matches);
          const ordered = applyOrderAndLimit(filtered, url.searchParams);
          const selectParam = url.searchParams.get('select');
          if (prefer.includes('count=exact')) {
            res.setHeader('content-range', `0-${Math.max(0, ordered.length - 1)}/${filtered.length}`);
          }
          res.statusCode = 200;
          if (req.method === 'HEAD') {
            res.end();
          } else {
            res.end(JSON.stringify(ordered.map((r) => projectRow(r, selectParam))));
          }
          return;
        }

        if (req.method === 'POST') {
          const parsed = JSON.parse(bodyStr || '{}');
          const items: Row[] = Array.isArray(parsed) ? parsed : [parsed];
          const inserted: Row[] = [];
          for (const item of items) {
            const row: Row = { id: seq[table]++, ...item };
            rows.push(row);
            inserted.push(row);
          }
          const selectParam = url.searchParams.get('select');
          res.statusCode = 201;
          if (prefer.includes('return=representation') || selectParam) {
            res.end(JSON.stringify(inserted.map((r) => projectRow(r, selectParam))));
          } else {
            res.end('');
          }
          return;
        }

        if (req.method === 'PATCH') {
          const patch = JSON.parse(bodyStr || '{}');
          const updated: Row[] = [];
          for (const r of rows) {
            if (matches(r)) {
              Object.assign(r, patch);
              updated.push(r);
            }
          }
          const selectParam = url.searchParams.get('select');
          res.statusCode = 200;
          if (prefer.includes('return=representation') || selectParam) {
            res.end(JSON.stringify(updated.map((r) => projectRow(r, selectParam))));
          } else {
            res.end('');
          }
          return;
        }

        if (req.method === 'DELETE') {
          for (let i = rows.length - 1; i >= 0; i--) {
            if (matches(rows[i])) rows.splice(i, 1);
          }
          res.statusCode = 204;
          res.end();
          return;
        }
      }

      res.statusCode = 404;
      res.end('Not found');
    });
  });

  return {
    server,
    tables,
    buckets,
    storageObjects,
  };
}

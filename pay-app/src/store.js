// Энгийн JSON файл дээрх хадгалалт. Бодит ачаалал ихсэх үед PostgreSQL руу шилжүүлэхэд хялбар.
import fs from 'node:fs';
import path from 'node:path';

export function createStore(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let db = { orders: [] };
  if (fs.existsSync(file)) db = JSON.parse(fs.readFileSync(file, 'utf8'));
  let pending = Promise.resolve();

  function save() {
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
    fs.renameSync(tmp, file);
  }
  // Бичих үйлдлүүдийг дараалалд оруулна
  function tx(fn) {
    const run = pending.then(() => { const r = fn(db); save(); return r; });
    pending = run.catch(() => {});
    return run;
  }

  return {
    all: () => [...db.orders].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    get: (id) => db.orders.find((o) => o.id === id),
    byInvoice: (inv) => db.orders.find((o) => o.invoiceId === inv),
    insert: (o) => tx((d) => { d.orders.push(o); return o; }),
    update: (id, patch) => tx((d) => {
      const o = d.orders.find((x) => x.id === id);
      if (o) Object.assign(o, patch, { updatedAt: new Date().toISOString() });
      return o;
    }),
  };
}

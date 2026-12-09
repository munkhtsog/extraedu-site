// QPay merchant API v2 client (https://merchant.qpay.mn/v2)
// Нууц мэдээллийг зөвхөн орчны хувьсагчаас (env) уншина.

export function createQPay(env = process.env) {
  const baseUrl = (env.QPAY_BASE_URL || 'https://merchant.qpay.mn').replace(/\/$/, '');
  const username = env.QPAY_USERNAME;
  const password = env.QPAY_PASSWORD;
  const invoiceCode = env.QPAY_INVOICE_CODE;
  const enabled = Boolean(username && password && invoiceCode);

  let token = null; // { access, refresh, accessExp, refreshExp }

  async function call(path, { method = 'POST', body, auth } = {}) {
    const res = await fetch(baseUrl + path, {
      method,
      headers: {
        Authorization: auth,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let data;
    try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
    if (!res.ok) {
      const err = new Error(`QPay ${path} ${res.status}: ${data.message || data.error || text.slice(0, 200)}`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function store(t) {
    const now = Date.now();
    token = {
      access: t.access_token,
      refresh: t.refresh_token,
      accessExp: now + ((t.expires_in || 600) - 30) * 1000,
      refreshExp: now + ((t.refresh_expires_in || 3600) - 30) * 1000,
    };
  }

  async function getToken() {
    const now = Date.now();
    if (token && now < token.accessExp) return token.access;
    if (token && now < token.refreshExp) {
      try {
        store(await call('/v2/auth/refresh', { auth: `Bearer ${token.refresh}` }));
        return token.access;
      } catch { /* refresh амжилтгүй бол шинээр нэвтэрнэ */ }
    }
    const basic = Buffer.from(`${username}:${password}`).toString('base64');
    store(await call('/v2/auth/token', { auth: `Basic ${basic}` }));
    return token.access;
  }

  async function authed(path, opts = {}) {
    try {
      return await call(path, { ...opts, auth: `Bearer ${await getToken()}` });
    } catch (e) {
      if (e.status === 401) { token = null; return call(path, { ...opts, auth: `Bearer ${await getToken()}` }); }
      throw e;
    }
  }

  return {
    enabled,
    /** Нэхэмжлэх үүсгэнэ. Буцаах: { invoice_id, qr_text, qr_image, qPay_shortUrl, urls[] } */
    createInvoice({ orderNo, amount, description, callbackUrl, receiverCode }) {
      return authed('/v2/invoice', {
        body: {
          invoice_code: invoiceCode,
          sender_invoice_no: orderNo,
          invoice_receiver_code: receiverCode || 'terminal',
          invoice_description: description.slice(0, 255),
          amount,
          callback_url: callbackUrl,
        },
      });
    },
    /** Нэхэмжлэхийн төлөлтийг шалгана. Буцаах: { count, paid_amount, rows[] } */
    checkPayment(invoiceId) {
      return authed('/v2/payment/check', {
        body: { object_type: 'INVOICE', object_id: invoiceId, offset: { page_number: 1, page_limit: 100 } },
      });
    },
    cancelInvoice(invoiceId) {
      return authed(`/v2/invoice/${encodeURIComponent(invoiceId)}`, { method: 'DELETE' });
    },
  };
}

# EXTRA EDU — сургалтын төлбөрийн апп (QPay)

Суралцагч сургалтаа сонгож, мэдээллээ бөглөөд QPay-ээр бүрэн төлбөрөө төлнө. Утсан дээр "Home screen-д нэмэх"-ээр апп шиг суулгаж болно (PWA).

## Боломжууд
- Сургалтын жагсаалт ба бүртгэлийн маягт (`courses.json`-оос уншина)
- QPay нэхэмжлэх үүсгэж QR код, банкны аппын товч (утсан дээр) харуулна
- Төлбөрийг автоматаар шалгана: QPay callback + 3 секунд тутам + минут тутам ар талд. Callback-д шууд итгэхгүй, `/v2/payment/check`-ээр баталгаажуулна
- Админ самбар `/admin`: төлбөрүүд, хайлт, шүүлт, нийт дүн, CSV татах
- QPay мэдээлэл оруулаагүй үед **туршилтын горим** (жинхэнэ мөнгө татахгүй, "төлсөн гэж дуурайх" товчтой)
- Гадны сан (dependency) байхгүй, зөвхөн Node.js 20+

## Ажиллуулах
```bash
cp .env.example .env     # утгуудаа бөглөнө
npm start                # http://localhost:3000
npm test                 # QPay-г дуурайсан бүтэн урсгалын тест
```
Docker: `docker build -t extraedu-pay . && docker run -p 3000:3000 --env-file .env -v $PWD/data:/app/data extraedu-pay`

## QPay холбох
1. QPay-тэй merchant гэрээ байгуулж `username`, `password`, `invoice_code` авна.
2. Тэдгээрийг серверийн `.env` файлд (эсвэл хостингийн env тохиргоонд) `QPAY_USERNAME`, `QPAY_PASSWORD`, `QPAY_INVOICE_CODE` болгож оруулна. **Нууц үгийг кодонд эсвэл чатад бүү бич.**
3. `PUBLIC_URL`-ийг интернэтээс хандах боломжтой HTTPS хаяг болгоно (жишээ нь `https://pay.extraedu.mn`). QPay төлбөрийн дараа `PUBLIC_URL/qpay/callback`-ийг дуудна.
4. Туршихдаа QPay-ийн sandbox хаягийг `QPAY_BASE_URL`-д тавьж болно (QPay-аас авна).

## Сургалт, үнэ өөрчлөх
`courses.json` засна (сервер дахин асаах шаардлагагүй). `active: false` болговол жагсаалтаас нуугдана. Шууд холбоос: `/?course=master-ai`.

## extraedu.mn сайттай холбох
Сайтын "Бүртгүүлэх" товчны холбоосыг `https://pay.extraedu.mn/?course=master-ai` болгоход л болно.

## Бүтэц
- `src/server.js` — HTTP сервер, API, админ
- `src/qpay.js` — QPay v2 клиент (token cache/refresh, invoice, payment/check)
- `src/store.js` — захиалгыг `data/orders.json`-д хадгална (дараа нь PostgreSQL руу шилжүүлж болно)
- `public/` — суралцагчийн хуудас, төлбөрийн хуудас, админ, PWA файлууд

## Render дээр байршуулах (pay.extraedu.mn)
1. [Render](https://dashboard.render.com) → **New → Blueprint** → `munkhtsog/extraedu-site` repo-г сонгоно. Repo-ийн үндсэн хавтас дахь `render.yaml`-ийг уншаад сервис, 1GB диск, домэйнийг автоматаар үүсгэнэ.
2. Асуух үед `QPAY_USERNAME`, `QPAY_PASSWORD`, `QPAY_INVOICE_CODE`-ийг оруулна (одоохондоо хоосон орхивол туршилтын горим).
3. Админ нууц үг: Render → extraedu-pay → **Environment** → `ADMIN_PASSWORD` (автоматаар үүсгэсэн).
4. Домэйн: extraedu.mn-ийн DNS-д `CNAME  pay  →  extraedu-pay.onrender.com` бичлэг нэмнэ. Render HTTPS-ийг өөрөө гаргана.
5. `main` руу push хийх бүрт автоматаар дахин байршина.

## AI Trader бүртгэл (виртуал данс)
extraedu.mn/ai-trader.html дээрх Agentic AI Trader-ийн хэрэглэгчийн бүртгэл энэ сервер дээр ажиллана (`src/trader.js`).
- `POST /api/trader/register`, `POST /api/trader/login`, `POST /api/trader/logout`, `GET /api/trader/me`, `PUT /api/trader/state`, `GET /api/trader/leaderboard`
- Зөвхөн виртуал үлдэгдэл, позиц, арилжааны түүх хадгална. Бодит мөнгө хүлээж авахгүй, бодит захиалга илгээхгүй.
- Нууц үгийг scrypt-ээр хэшлэж, нэвтрэх токеныг SHA-256 хэшээр хадгална (30 хоног). 15 минутад 10-аас олон буруу оролдлогыг түгжинэ.
- Өгөгдөл: `TRADER_FILE` (анхдагч нь `DATA_FILE`-ийн хавтаст `trader.json`, Render дээр `/var/data/trader.json`).
- Зөвшөөрөгдсөн домэйн: `TRADER_ORIGINS` (анхдагч `https://extraedu.mn,https://www.extraedu.mn`).

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
const multer = require('multer');
const ExcelJS = require('exceljs');
const JSZip = require('jszip');
const { get: getBlob, put: putBlob } = require('@vercel/blob');

let DatabaseSync = null;
try {
  ({ DatabaseSync } = require('node:sqlite'));
} catch (error) {
  console.warn('node:sqlite is unavailable in this runtime; running without SQLite persistence.');
}

const app = express();
const PORT = process.env.PORT || 3000;
const WHATSAPP_NUMBER = '201286664149';
const WALLET_TRANSFER_WHATSAPP_NUMBER = '201144408768';
const ORDER_NOTIFICATION_NUMBER = normalizeWhatsAppRecipient(
  process.env.ORDER_NOTIFICATION_NUMBER || '01111147968'
);
const WHATSAPP_API_TOKEN = process.env.WHATSAPP_API_TOKEN || '';
const WHATSAPP_PHONE_NUMBER_ID = process.env.WHATSAPP_PHONE_NUMBER_ID || '';
const CATALOG_BLOB_PATH = 'catalog/current.xlsx';
const CATALOG_PATH = path.resolve(
  process.env.CATALOG_PATH || path.join(__dirname, 'يبيب.xls.xlsx')
);
const DATABASE_PATH = path.resolve(
  process.env.DB_PATH ||
    (process.env.VERCEL
      ? path.join('/tmp', 'pepse-parts-data', 'orders.sqlite')
      : path.join(__dirname, '..', 'pepse-parts-data', 'orders.sqlite'))
);
const MAX_ORDER_QUANTITY = 9999;
const STORE_PICKUP_ADDRESS = 'العتبة - شارع محمد علي، عمارة أبو الجوخ، الدور الثالث';
let catalogImageMap = new Map();
const EGYPT_GOVERNORATES = new Set([
  'القاهرة',
  'الجيزة',
  'الإسكندرية',
  'القليوبية',
  'البحيرة',
  'مطروح',
  'دمياط',
  'الدقهلية',
  'كفر الشيخ',
  'الغربية',
  'المنوفية',
  'الشرقية',
  'الإسماعيلية',
  'بورسعيد',
  'السويس',
  'شمال سيناء',
  'جنوب سيناء',
  'بني سويف',
  'الفيوم',
  'المنيا',
  'أسيوط',
  'الوادي الجديد',
  'سوهاج',
  'قنا',
  'الأقصر',
  'أسوان',
  'البحر الأحمر',
]);
let catalogByName = new Map();
let catalogRowsByName = new Map();
let catalogInitPromise = null;
let catalogUpdateInProgress = false;

let database = null;
if (DatabaseSync && !process.env.VERCEL) {
  fs.mkdirSync(path.dirname(DATABASE_PATH), { recursive: true });

  database = new DatabaseSync(DATABASE_PATH);
  database.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT NOT NULL CHECK (type IN ('catalog_order', 'contact')),
      shop_name TEXT NOT NULL,
      phone TEXT NOT NULL,
      request_type TEXT,
      details TEXT NOT NULL,
      items_json TEXT NOT NULL DEFAULT '[]',
      coupon_code TEXT,
      discount_amount REAL NOT NULL DEFAULT 0,
      total_price REAL,
      reference TEXT,
      status TEXT NOT NULL DEFAULT 'new'
        CHECK (status IN ('new', 'confirmed', 'shipped', 'cancelled')),
      fulfillment_status TEXT NOT NULL DEFAULT 'preparing'
        CHECK (fulfillment_status IN ('preparing', 'ready', 'shipped', 'cancelled')),
      tracking_token_hash TEXT,
      status_updated_at TEXT,
      payment_method TEXT
        CHECK (payment_method IN ('cash_on_delivery', 'instapay', 'wallet_transfer')),
      fulfillment_method TEXT NOT NULL DEFAULT 'shipping'
        CHECK (fulfillment_method IN ('shipping', 'pickup')),
      shipping_company TEXT,
      delivery_governorate TEXT,
      delivery_address TEXT,
      delivery_landmark TEXT,
      payment_status TEXT NOT NULL DEFAULT 'unpaid'
        CHECK (payment_status IN ('unpaid', 'paid')),
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS orders_created_at_idx ON orders(created_at DESC);
    CREATE TABLE IF NOT EXISTS coupons (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL COLLATE NOCASE UNIQUE,
      discount_type TEXT NOT NULL CHECK (discount_type IN ('percentage', 'fixed')),
      discount_value REAL NOT NULL CHECK (discount_value > 0),
      min_subtotal REAL,
      min_product_quantity INTEGER,
      product_names_json TEXT NOT NULL DEFAULT '[]',
      active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS catalog_overrides (
      product_name TEXT PRIMARY KEY,
      price REAL NOT NULL CHECK (price > 0),
      stock_quantity INTEGER NOT NULL CHECK (stock_quantity >= 0),
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS admin_users (
      username_key TEXT PRIMARY KEY,
      username TEXT NOT NULL,
      password_salt TEXT,
      password_hash TEXT,
      permissions_json TEXT NOT NULL DEFAULT '[]',
      setup_token_hash TEXT,
      setup_expires_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS admin_password (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      password_salt TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
  const couponColumns = database.prepare('PRAGMA table_info(coupons)').all();
  if (!couponColumns.some((column) => column.name === 'min_subtotal')) {
    database.exec('ALTER TABLE coupons ADD COLUMN min_subtotal REAL');
  }
  if (!couponColumns.some((column) => column.name === 'min_product_quantity')) {
    database.exec('ALTER TABLE coupons ADD COLUMN min_product_quantity INTEGER');
  }
  if (!couponColumns.some((column) => column.name === 'product_names_json')) {
    database.exec("ALTER TABLE coupons ADD COLUMN product_names_json TEXT NOT NULL DEFAULT '[]'");
  }
  const orderColumns = database.prepare('PRAGMA table_info(orders)').all();
  if (!orderColumns.some((column) => column.name === 'reference')) {
    database.exec('ALTER TABLE orders ADD COLUMN reference TEXT');
  }
  if (!orderColumns.some((column) => column.name === 'payment_method')) {
    database.exec('ALTER TABLE orders ADD COLUMN payment_method TEXT');
  }
  if (!orderColumns.some((column) => column.name === 'fulfillment_method')) {
    database.exec(`
      ALTER TABLE orders ADD COLUMN fulfillment_method TEXT NOT NULL DEFAULT 'shipping'
        CHECK (fulfillment_method IN ('shipping', 'pickup'))
    `);
  }
  if (!orderColumns.some((column) => column.name === 'shipping_company')) {
    database.exec('ALTER TABLE orders ADD COLUMN shipping_company TEXT');
  }
  if (!orderColumns.some((column) => column.name === 'delivery_governorate')) {
    database.exec('ALTER TABLE orders ADD COLUMN delivery_governorate TEXT');
  }
  if (!orderColumns.some((column) => column.name === 'delivery_address')) {
    database.exec('ALTER TABLE orders ADD COLUMN delivery_address TEXT');
  }
  if (!orderColumns.some((column) => column.name === 'delivery_landmark')) {
    database.exec('ALTER TABLE orders ADD COLUMN delivery_landmark TEXT');
  }
  if (!orderColumns.some((column) => column.name === 'payment_status')) {
    database.exec(`
      ALTER TABLE orders ADD COLUMN payment_status TEXT NOT NULL DEFAULT 'unpaid'
        CHECK (payment_status IN ('unpaid', 'paid'))
    `);
  }
  if (!orderColumns.some((column) => column.name === 'coupon_code')) {
    database.exec('ALTER TABLE orders ADD COLUMN coupon_code TEXT');
  }
  if (!orderColumns.some((column) => column.name === 'discount_amount')) {
    database.exec('ALTER TABLE orders ADD COLUMN discount_amount REAL NOT NULL DEFAULT 0');
  }
  if (!orderColumns.some((column) => column.name === 'total_price')) {
    database.exec('ALTER TABLE orders ADD COLUMN total_price REAL');
  }
  if (!orderColumns.some((column) => column.name === 'fulfillment_status')) {
    database.exec(`
      ALTER TABLE orders ADD COLUMN fulfillment_status TEXT NOT NULL DEFAULT 'preparing'
        CHECK (fulfillment_status IN ('preparing', 'ready', 'shipped', 'cancelled'))
    `);
    database.exec(`
      UPDATE orders
      SET fulfillment_status = CASE
        WHEN status = 'shipped' THEN 'shipped'
        WHEN status = 'cancelled' THEN 'cancelled'
        ELSE 'preparing'
      END
    `);
  }
  if (!orderColumns.some((column) => column.name === 'tracking_token_hash')) {
    database.exec('ALTER TABLE orders ADD COLUMN tracking_token_hash TEXT');
  }
  if (!orderColumns.some((column) => column.name === 'modification_log')) {
    database.exec('ALTER TABLE orders ADD COLUMN modification_log TEXT');
  }
  if (!orderColumns.some((column) => column.name === 'modification_note')) {
    database.exec('ALTER TABLE orders ADD COLUMN modification_note TEXT');
  }
  const ordersWithoutReference = database.prepare(`
    SELECT id FROM orders
    WHERE type = 'catalog_order' AND (reference IS NULL OR reference = '')
  `).all();
  for (const order of ordersWithoutReference) {
    database.prepare('UPDATE orders SET reference = ? WHERE id = ?')
      .run(crypto.randomBytes(5).toString('hex').toUpperCase(), order.id);
  }
  if (!orderColumns.some((column) => column.name === 'status_updated_at')) {
    database.exec('ALTER TABLE orders ADD COLUMN status_updated_at TEXT');
  }
  const orderTableSql = database
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'orders'")
    .get().sql;
  const paymentMethodCheck = orderTableSql.match(/check\s*\(\s*payment_method\b[^)]*/i);
  if (paymentMethodCheck && !/wallet_transfer/i.test(paymentMethodCheck[0])) {
    const previousSequence =
      database.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'orders'").get()?.seq || 0;
    database.exec(`
      BEGIN IMMEDIATE;
      CREATE TABLE orders_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        type TEXT NOT NULL CHECK (type IN ('catalog_order', 'contact')),
        shop_name TEXT NOT NULL,
        phone TEXT NOT NULL,
        request_type TEXT,
        details TEXT NOT NULL,
        items_json TEXT NOT NULL DEFAULT '[]',
        coupon_code TEXT,
        discount_amount REAL NOT NULL DEFAULT 0,
        total_price REAL,
        reference TEXT,
        status TEXT NOT NULL DEFAULT 'new'
          CHECK (status IN ('new', 'confirmed', 'shipped', 'cancelled')),
        fulfillment_status TEXT NOT NULL DEFAULT 'preparing'
          CHECK (fulfillment_status IN ('preparing', 'ready', 'shipped', 'cancelled')),
        tracking_token_hash TEXT,
        status_updated_at TEXT,
        payment_method TEXT
          CHECK (payment_method IN ('cash_on_delivery', 'instapay', 'wallet_transfer')),
        fulfillment_method TEXT NOT NULL DEFAULT 'shipping'
          CHECK (fulfillment_method IN ('shipping', 'pickup')),
        shipping_company TEXT,
        delivery_governorate TEXT,
        delivery_address TEXT,
        delivery_landmark TEXT,
        payment_status TEXT NOT NULL DEFAULT 'unpaid'
          CHECK (payment_status IN ('unpaid', 'paid')),
        created_at TEXT NOT NULL
      );
      INSERT INTO orders_new (
        id, type, shop_name, phone, request_type, details, items_json, coupon_code,
        discount_amount, total_price, reference, status, fulfillment_status,
        tracking_token_hash, status_updated_at,
        payment_method, fulfillment_method, shipping_company, delivery_governorate,
        delivery_address, delivery_landmark, payment_status, created_at
      )
      SELECT
        id, type, shop_name, phone, request_type, details, items_json, coupon_code,
        discount_amount, total_price, reference, status, fulfillment_status,
        tracking_token_hash, status_updated_at,
        payment_method, fulfillment_method, shipping_company, delivery_governorate,
        delivery_address, delivery_landmark, payment_status, created_at
      FROM orders;
      DROP TABLE orders;
      ALTER TABLE orders_new RENAME TO orders;
      COMMIT;
    `);
    const currentSequence = database
      .prepare("SELECT seq FROM sqlite_sequence WHERE name = 'orders'")
      .get()?.seq || 0;
    if (previousSequence > currentSequence) {
      database.prepare("UPDATE sqlite_sequence SET seq = ? WHERE name = 'orders'")
        .run(previousSequence);
    }
  }
  database.exec(`
    CREATE INDEX IF NOT EXISTS orders_created_at_idx ON orders(created_at DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS orders_reference_idx ON orders(reference);
    CREATE UNIQUE INDEX IF NOT EXISTS orders_tracking_token_hash_idx
      ON orders(tracking_token_hash) WHERE tracking_token_hash IS NOT NULL;
    CREATE TABLE IF NOT EXISTS order_labels (
      order_id INTEGER PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,
      content_type TEXT NOT NULL CHECK (
        content_type IN ('image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif')
      ),
      file_name TEXT NOT NULL,
      file_data BLOB NOT NULL,
      created_at TEXT NOT NULL
    );
  `);
} else if (process.env.VERCEL) {
  console.warn('Persistent order storage is unavailable on Vercel until a shared database is configured.');
}

app.use(express.json({ limit: '1mb' }));

const catalogUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, callback) => {
    const allowedMime = [
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.ms-excel',
    ];
    if (path.extname(file.originalname).toLowerCase() !== '.xlsx') {
      return callback(new Error('يجب رفع ملف Excel بصيغة XLSX.'));
    }
    if (!allowedMime.includes(file.mimetype) && file.mimetype !== 'application/octet-stream') {
      return callback(new Error('نوع الملف المرفوع غير صالح.'));
    }
    callback(null, true);
  },
});

const orderLabelUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, callback) => {
    if (!['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'].includes(file.mimetype)) {
      return callback(new Error('ارفع صورة بوليصة بصيغة JPG أو PNG أو WEBP أو HEIC.'));
    }
    callback(null, true);
  },
});

app.disable('x-powered-by');

const requestCounts = new Map();
const orderLookupAttempts = new Map();
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data: https:; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; connect-src 'self' http://localhost:3000 http://127.0.0.1:3000; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
    'Cross-Origin-Opener-Policy': 'same-origin',
  });

  if (req.path.startsWith('/api/') && req.method !== 'GET') {
    const key = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    const state = requestCounts.get(key) || { count: 0, resetAt: now + 60_000 };
    if (now > state.resetAt) {
      state.count = 0;
      state.resetAt = now + 60_000;
    }
    state.count += 1;
    requestCounts.set(key, state);
    if (state.count > 60) {
      res.set('Retry-After', '60');
      return res.status(429).json({ success: false, error: 'طلبات كثيرة جدًا. حاول بعد دقيقة.' });
    }
  }
  next();
});

function isNonEmptyString(value, maxLength) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= maxLength;
}

function normalizePhoneNumber(value) {
  return value.replace(/[٠-٩]/g, (digit) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
    .replace(/[^\d]/g, '')
    .replace(/^20(?=1\d{9}$)/, '0');
}

function normalizeWhatsAppRecipient(value) {
  const digits = value.replace(/[٠-٩]/g, (digit) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
    .replace(/[^\d]/g, '');
  if (/^01\d{9}$/.test(digits)) return `20${digits.slice(1)}`;
  if (/^20\d{10}$/.test(digits)) return digits;
  return digits;
}

function parseCatalogQuantities(requestedItems) {
  if (!Array.isArray(requestedItems) || requestedItems.length === 0 || requestedItems.length > 100) {
    return { error: 'سلة الطلب غير صالحة.' };
  }

  const quantitiesByName = new Map();
  for (const requestedItem of requestedItems) {
    const name = requestedItem && typeof requestedItem.name === 'string'
      ? requestedItem.name.trim()
      : '';
    const quantity = requestedItem && requestedItem.quantity;
    if (!isNonEmptyString(name, 160) ||
      !Number.isSafeInteger(quantity) ||
      quantity < 1 ||
      quantity > MAX_ORDER_QUANTITY) {
      return { error: 'تحقق من أصناف الطلب وكمياتها.' };
    }

    quantitiesByName.set(name, (quantitiesByName.get(name) || 0) + quantity);
  }

  if (quantitiesByName.size > 100) {
    return { error: 'سلة الطلب غير صالحة.' };
  }

  return { quantitiesByName };
}

function roundCurrency(amount) {
  return Math.round((amount + Number.EPSILON) * 100) / 100;
}

function normalizeCouponCode(value) {
  if (typeof value !== 'string') return null;
  const code = value.trim().toUpperCase();
  return /^[A-Z0-9_-]{3,40}$/.test(code) ? code : null;
}

function parseCouponInput(body) {
  const code = normalizeCouponCode(body && body.code);
  const discountType = body && body.discountType;
  const discountValue = body && body.discountValue;
  const rawMinSubtotal = body && body.minSubtotal;
  const rawMinProductQuantity = body && body.minProductQuantity;
  const rawProductNames = body && body.productNames;
  if (!code) return { error: 'اكتب كودًا من 3 إلى 40 حرفًا إنجليزيًا أو رقمًا أو - أو _.' };
  if (!['percentage', 'fixed'].includes(discountType)) {
    return { error: 'اختر نوع خصم صحيحًا.' };
  }
  if (typeof discountValue !== 'number' || !Number.isFinite(discountValue) ||
    discountValue <= 0 ||
    (discountType === 'percentage' && discountValue > 100)) {
    return {
      error: discountType === 'percentage'
        ? 'نسبة الخصم يجب أن تكون أكبر من صفر ولا تتجاوز 100%.'
        : 'قيمة الخصم يجب أن تكون أكبر من صفر.',
    };
  }
  const roundedDiscountValue = roundCurrency(discountValue);
  if (!Number.isFinite(roundedDiscountValue) || roundedDiscountValue <= 0) {
    return {
      error: discountType === 'percentage'
        ? 'نسبة الخصم يجب أن تكون أكبر من صفر ولا تتجاوز 100%.'
        : 'قيمة الخصم يجب أن تكون أكبر من صفر.',
    };
  }
  const minSubtotal = rawMinSubtotal === null || rawMinSubtotal === undefined || rawMinSubtotal === ''
    ? null
    : Number(rawMinSubtotal);
  if (minSubtotal !== null && (!Number.isFinite(minSubtotal) || minSubtotal <= 0)) {
    return { error: 'الحد الأدنى للفاتورة يجب أن يكون مبلغًا أكبر من صفر.' };
  }
  if (rawProductNames !== undefined && rawProductNames !== null && !Array.isArray(rawProductNames)) {
    return { error: 'قائمة المنتجات المختارة غير صالحة.' };
  }
  if (Array.isArray(rawProductNames) &&
    rawProductNames.some((name) => typeof name !== 'string' || !name.trim())) {
    return { error: 'قائمة المنتجات المختارة غير صالحة.' };
  }
  const productNames = Array.isArray(rawProductNames)
    ? [...new Set(rawProductNames.map((name) => name.trim()))]
    : [];
  if (productNames.length > 50 || productNames.some((name) => name.length > 200)) {
    return { error: 'اختيار المنتجات غير صالح.' };
  }
  if (productNames.some((name) => !catalogByName.has(name))) {
    return { error: 'يوجد منتج مختار غير موجود في الكتالوج الحالي.' };
  }
  const hasProductQuantity = rawMinProductQuantity !== null &&
    rawMinProductQuantity !== undefined && rawMinProductQuantity !== '';
  const minProductQuantity = hasProductQuantity ? Number(rawMinProductQuantity) : null;
  if (hasProductQuantity &&
    (!Number.isSafeInteger(minProductQuantity) || minProductQuantity < 1 || minProductQuantity > 1000000)) {
    return { error: 'الحد الأدنى لكمية المنتجات يجب أن يكون عددًا صحيحًا موجبًا.' };
  }
  if ((productNames.length > 0) !== hasProductQuantity) {
    return { error: 'اختر المنتجات وحدد أقل كمية مطلوبة لها، أو اترك الشرطين فارغين.' };
  }
  return {
    code,
    discountType,
    discountValue: roundedDiscountValue,
    minSubtotal: minSubtotal === null ? null : roundCurrency(minSubtotal),
    minProductQuantity,
    productNames,
  };
}

function getPricedCatalogItems(requestedItems) {
  const parsed = parseCatalogQuantities(requestedItems);
  if (parsed.error) return parsed;

  const items = [];
  for (const [name, quantity] of parsed.quantitiesByName) {
    const product = catalogByName.get(name);
    if (!product) return { error: 'يوجد صنف غير متاح في الكتالوج.' };
    if (quantity > (product.maxQuantity || MAX_ORDER_QUANTITY)) {
      return {
        error: `الحد الأقصى لطلب ${name} هو ${product.maxQuantity || MAX_ORDER_QUANTITY} قطعة.`,
      };
    }
    items.push({ name, quantity, unitPrice: product.price, category: product.category });
  }
  return { items };
}

function getCouponDiscount(code, subtotal, items = []) {
  const normalizedCode = normalizeCouponCode(code);
  if (!normalizedCode) return { error: 'كود القسيمة غير صحيح.' };
  if (!database) return { error: 'إدارة القسائم غير متاحة الآن.' };

  const row = database.prepare(`
    SELECT code, discount_type, discount_value, min_subtotal,
      min_product_quantity, product_names_json
    FROM coupons
    WHERE code = ? COLLATE NOCASE AND active = 1
  `).get(normalizedCode);
  if (!row) {
    return {
      error: 'القسيمة غير صحيحة أو غير مفعّلة.',
      code: 'COUPON_INVALID',
    };
  }

  const roundedSubtotal = roundCurrency(subtotal);
  let productNames;
  try {
    productNames = JSON.parse(row.product_names_json || '[]');
  } catch (error) {
    console.error(`Invalid product conditions stored for coupon ${row.code}.`, error);
    throw new Error('إعدادات شرط المنتجات في القسيمة غير صالحة.');
  }
  if (!Array.isArray(productNames)) {
    throw new Error('إعدادات شرط المنتجات في القسيمة غير صالحة.');
  }
  const hasSubtotalCondition = Number.isFinite(row.min_subtotal) && row.min_subtotal > 0;
  const hasProductCondition = Number.isSafeInteger(row.min_product_quantity) &&
    row.min_product_quantity > 0 && productNames.length > 0;
  const productQuantity = items.reduce(
    (quantity, item) => productNames.includes(item.name) ? quantity + item.quantity : quantity,
    0
  );
  const subtotalConditionMet = hasSubtotalCondition && roundedSubtotal >= row.min_subtotal;
  const productConditionMet = hasProductCondition && productQuantity >= row.min_product_quantity;
  if ((hasSubtotalCondition || hasProductCondition) &&
    !(subtotalConditionMet || productConditionMet)) {
    const conditions = [];
    if (hasSubtotalCondition) {
      conditions.push(`فاتورة بقيمة ${row.min_subtotal.toLocaleString('en-EG')} جنيه على الأقل`);
    }
    if (hasProductCondition) {
      conditions.push(
        `شراء ${row.min_product_quantity} قطعة على الأقل من: ${productNames.join('، ')}`
      );
    }
    return {
      error: `لا تنطبق القسيمة. يلزم ${conditions.join(' أو ')}.`,
      code: 'COUPON_INVALID',
    };
  }
  const requestedDiscount = row.discount_type === 'percentage'
    ? roundedSubtotal * row.discount_value / 100
    : row.discount_value;
  const discountAmount = roundCurrency(Math.min(roundedSubtotal, requestedDiscount));
  return {
    coupon: {
      code: row.code,
      discountType: row.discount_type,
      discountValue: row.discount_value,
      minSubtotal: row.min_subtotal,
      minProductQuantity: row.min_product_quantity,
      productNames,
    },
    discountAmount,
    totalPrice: roundCurrency(roundedSubtotal - discountAmount),
  };
}

function getReservedCatalogQuantities() {
  if (!database) throw new Error('Orders database is unavailable.');

  const rows = database.prepare(`
    SELECT items_json FROM orders
    WHERE type = 'catalog_order'
      AND status IN ('new', 'confirmed')
  `).all();
  const reserved = new Map();

  for (const row of rows) {
    const items = JSON.parse(row.items_json);
    if (!Array.isArray(items)) throw new Error('Stored catalog order items are invalid.');
    for (const item of items) {
      if (!item || typeof item.name !== 'string' ||
        !Number.isSafeInteger(item.quantity) || item.quantity < 1) {
        throw new Error('Stored catalog order item is invalid.');
      }
      reserved.set(item.name, (reserved.get(item.name) || 0) + item.quantity);
    }
  }

  return reserved;
}

function getUnavailableCatalogItems(quantitiesByName) {
  const reserved = getReservedCatalogQuantities();
  return Array.from(quantitiesByName, ([name, quantity]) => {
    const product = catalogByName.get(name);
    return !product ||
      quantity > (product.maxQuantity || MAX_ORDER_QUANTITY) ||
      quantity > product.stockQuantity - (reserved.get(name) || 0)
      ? name
      : null;
  }).filter(Boolean);
}

function catalogOrderItemsMatch(existingItemsJson, requestedItems) {
  const existingItems = JSON.parse(existingItemsJson);
  if (!Array.isArray(existingItems)) return false;
  const existingQuantities = new Map();
  for (const item of existingItems) {
    if (!item || typeof item.name !== 'string' ||
      !Number.isSafeInteger(item.quantity) || item.quantity < 1) return false;
    existingQuantities.set(
      item.name,
      (existingQuantities.get(item.name) || 0) + item.quantity
    );
  }
  return existingQuantities.size === requestedItems.length &&
    requestedItems.every((item) => existingQuantities.get(item.name) === item.quantity);
}

function getCellValue(row, column) {
  const value = row.getCell(column).value;
  if (value && typeof value === 'object') {
    if ('result' in value) return value.result;
    if (Array.isArray(value.richText)) {
      return value.richText.map((part) => part.text).join('');
    }
  }
  return value;
}

function toFiniteNumber(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const number = Number(value.trim());
    if (Number.isFinite(number)) return number;
  }
  return null;
}

function isEmptyCell(value) {
  return value === null || value === undefined || value === '';
}

function getCatalogSection(value) {
  if (typeof value !== 'string') return '';
  const normalized = value
    .trim()
    .toLocaleLowerCase('ar')
    .replace(/[\u0640_\-\s]+/g, '');

  if (['lcd', 'شاشات', 'شاشة'].includes(normalized)) return 'lcd';
  if (['بطاريه', 'بطارية', 'بطاريات'].includes(normalized)) return 'battery';
  return '';
}

function getCatalogMarkup(name, category) {
  const isBattery = category === 'battery';
  const isJt = /(?:^|[^A-Za-z0-9])JT(?=$|[^A-Za-z0-9]|\d)/i.test(name);
  const isOrNew = /(?:^|[^A-Za-z0-9])OR(?:G)?\s*NEW(?=$|[^A-Za-z0-9])/i.test(name);
  const lcdMarkup = toFiniteNumber(process.env.CATALOG_LCD_MARKUP) ?? 10;
  return isBattery || isJt || isOrNew ? 0 : lcdMarkup;
}

function getCatalogPrice(name, category, basePrice) {
  return basePrice + getCatalogMarkup(name, category);
}

const LCD_IMAGE_DIR = path.join(__dirname, 'lcd-images');

function normalizeImageModel(value) {
  return value
    .toLocaleLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/[^a-z0-9\u0600-\u06ff]+/gi, ' ')
    .replace(/\b(lcd|org|new|jt|vip|or|the|plus)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function getImageQuality(value) {
  if (/(?:^|[^a-z0-9])jt(?:$|[^a-z0-9])/i.test(value)) return 'jt';
  if (/(?:^|[^a-z0-9])vip(?:$|[^a-z0-9])/i.test(value)) return 'vip';
  if (/(?:OR(?:G)?\s*NEW)/i.test(value)) return 'ornew';
  return '';
}

function buildCatalogImageMap(catalog) {
  const imageMap = new Map();
  if (!fs.existsSync(LCD_IMAGE_DIR)) return imageMap;

  const normalizeText = (value) =>
    String(value || '')
      .toLocaleLowerCase()
      .replace(/[أإآ]/g, 'ا')
      .replace(/ى/g, 'ي')
      .replace(/100\s*%/g, ' ')
      .replace(/[^a-z0-9\u0600-\u06ff+]+/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  const extractModelTokens = (value) =>
    normalizeText(value)
      .replace(/\b(lcd|org|new|jt|vip|or|the|plus|incell|oled|hd|copy|توكيل|سيلفر|اورنج|خلع|باغه|باغة|فرام|بفرام)\b/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .split(' ')
      .filter((t) => t.length >= 2);

  const imageFiles = fs.readdirSync(LCD_IMAGE_DIR).filter((file) =>
    /\.(?:jpe?g|png|webp)$/i.test(file)
  );

  for (const imageFile of imageFiles) {
    const stem = path.parse(imageFile).name;
    const imageQuality = getImageQuality(stem);
    const stemTokens = extractModelTokens(stem);
    if (stemTokens.length === 0) continue;

    const candidates = [];
    for (const name of catalog.keys()) {
      if (/بطاريه|بطارية|battery/i.test(name)) continue;

      if (imageQuality === 'jt' && !/(?:^|[^a-z0-9])jt(?:$|[^a-z0-9])/i.test(name)) {
        continue;
      }
      if (imageQuality === 'vip' && !/(?:^|[^a-z0-9])vip(?:$|[^a-z0-9])/i.test(name)) {
        continue;
      }
      if (
        imageQuality === 'ornew' &&
        !/(?:^|[^a-z0-9])(?:or(?:g)?\s*new)(?:$|[^a-z0-9])/i.test(name)
      ) {
        continue;
      }

      const nameTokens = extractModelTokens(name);
      if (nameTokens.length === 0) continue;

      const matchedCount = stemTokens.filter((sTok) =>
        nameTokens.some(
          (nTok) =>
            nTok === sTok ||
            (sTok.length >= 3 && nTok.startsWith(sTok)) ||
            (nTok.length >= 3 && sTok.startsWith(nTok))
        )
      ).length;

      if (matchedCount === stemTokens.length) {
        candidates.push({ name, score: matchedCount / nameTokens.length });
      }
    }

    candidates.sort((a, b) => b.score - a.score);
    for (const item of candidates) {
      if (!imageMap.has(item.name)) {
        imageMap.set(item.name, `/lcd-images/${encodeURIComponent(imageFile)}`);
      }
    }
  }

  return imageMap;
}

function hasSharedCatalogStorage() {
  return Boolean(
    process.env.BLOB_READ_WRITE_TOKEN ||
      (process.env.BLOB_STORE_ID && process.env.VERCEL_OIDC_TOKEN)
  );
}

async function getSharedCatalogBuffer() {
  if (!hasSharedCatalogStorage()) return null;

  const blob = await getBlob(CATALOG_BLOB_PATH, {
    access: 'private',
    useCache: false,
  });
  if (!blob) return null;
  if (blob.statusCode !== 200 || !blob.stream) {
    throw new Error('تعذر قراءة ملف الكتالوج من التخزين المشترك.');
  }
  return Buffer.from(await new Response(blob.stream).arrayBuffer());
}

async function refreshSharedCatalog() {
  const buffer = await getSharedCatalogBuffer();
  if (buffer) {
    await loadCatalog(buffer);
  } else if (catalogByName.size === 0) {
    await ensureCatalogReady();
  }
}

async function parseCatalog(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const spreadsheetNamespace = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const appPropertiesNamespace = 'http://schemas.openxmlformats.org/officeDocument/2006/extended-properties';
  const xmlEntries = Object.values(zip.files).filter((entry) =>
    !entry.dir && entry.name.endsWith('.xml')
  );
  for (const entry of xmlEntries) {
    const xml = await entry.async('string');
    const normalizedXml = xml
      .replace(new RegExp(`xmlns:x="${spreadsheetNamespace}"`, 'g'), `xmlns="${spreadsheetNamespace}"`)
      .replace(/(<\/?)x:/g, '$1')
      .replace(new RegExp(`xmlns:ap="${appPropertiesNamespace}"`, 'g'), `xmlns="${appPropertiesNamespace}"`)
      .replace(/(<\/?)ap:/g, '$1');
    zip.file(entry.name, normalizedXml);
  }

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await zip.generateAsync({ type: 'nodebuffer' }), {
    ignoreNodes: ['tableParts'],
  });
  const sheet = workbook.worksheets[0];
  if (!sheet) throw new Error('The catalog workbook has no worksheets.');

  const extractText = (cellVal) => {
    if (cellVal === null || cellVal === undefined) return '';
    if (typeof cellVal === 'object') {
      if (cellVal.text) return String(cellVal.text).trim();
      if (Array.isArray(cellVal.richText)) return cellVal.richText.map((p) => p.text).join('').trim();
      if (cellVal.result !== undefined) return String(cellVal.result).trim();
    }
    return String(cellVal).trim();
  };

  let headerRowNum = 0;
  let nameCol = 2;
  let priceCol = 4;
  let mainBranchCol = 4;
  let shopCol = 6;
  let totalQtyCol = null;
  let qtyCol = null;
  const productRows = new Map();

  for (let r = 1; r <= Math.min(5, sheet.rowCount); r += 1) {
    const row = sheet.getRow(r);
    for (let col = 1; col <= sheet.columnCount; col += 1) {
      const txt = extractText(getCellValue(row, col));
      if (txt === 'الصنف') {
        headerRowNum = r;
        nameCol = col;
      }
    }
    if (headerRowNum > 0) {
      for (let col = 1; col <= sheet.columnCount; col += 1) {
        const txt = extractText(getCellValue(row, col));
        if (txt === 'سعر1' || txt === 'السعر') priceCol = col;
        else if (txt === 'الفرع الرئيسى' || txt === 'الفرع الرئيسي') mainBranchCol = col;
        else if (txt === 'المحل') shopCol = col;
        else if (txt === 'إجمالي الكمية' || txt === 'اجمالي الكمية') totalQtyCol = col;
        else if (txt === 'كمية' || txt === 'الكمية') qtyCol = col;
      }
      break;
    }
  }

  console.log('Detected Columns:', { headerRowNum, nameCol, priceCol, totalQtyCol, qtyCol, mainBranchCol, shopCol });

  const nextCatalog = new Map();
  let section = '';
  const startRow = headerRowNum > 0 ? headerRowNum + 1 : 1;

  for (let rowNumber = startRow; rowNumber <= sheet.rowCount; rowNumber += 1) {
    const row = sheet.getRow(rowNumber);
    const name = extractText(getCellValue(row, nameCol));
    if (!name) continue;

    let hasOtherData = false;
    for (let col = 1; col <= sheet.columnCount; col += 1) {
      if (col === nameCol) continue;
      const val = extractText(getCellValue(row, col));
      if (val !== '') {
        hasOtherData = true;
        break;
      }
    }

    if (!hasOtherData) {
      section = name;
      continue;
    }

    const normalizedSection = getCatalogSection(section);
    if (!normalizedSection) continue;

    const basePrice = toFiniteNumber(extractText(getCellValue(row, priceCol)));
    let stockQuantity = 0;

    if (totalQtyCol !== null) {
      stockQuantity = toFiniteNumber(extractText(getCellValue(row, totalQtyCol))) || 0;
    } else if (qtyCol !== null && sheet.columnCount < 9) {
      stockQuantity = toFiniteNumber(extractText(getCellValue(row, qtyCol))) || 0;
    } else {
      const mainBranchQuantity = toFiniteNumber(extractText(getCellValue(row, mainBranchCol))) || 0;
      const shopQuantity = toFiniteNumber(extractText(getCellValue(row, shopCol))) || 0;
      stockQuantity = mainBranchQuantity + shopQuantity;
    }

    if (basePrice === null || basePrice <= 0) continue;
    if (productRows.has(name)) {
      throw new Error(`Duplicate product name in catalog: ${name}`);
    }

    productRows.set(name, {
      name,
      rowNumber,
      category: normalizedSection === 'lcd' ? 'lcd' : 'battery',
      basePrice,
      price: getCatalogPrice(
        name,
        normalizedSection === 'lcd' ? 'lcd' : 'battery',
        basePrice
      ),
      stockQuantity,
    });
    if (stockQuantity <= 0) continue;

    nextCatalog.set(name, {
      name,
      category: normalizedSection === 'lcd' ? 'lcd' : 'battery',
      price: getCatalogPrice(name, normalizedSection === 'lcd' ? 'lcd' : 'battery', basePrice),
      stockQuantity,
      maxQuantity: null,
    });
  }

  if (nextCatalog.size === 0) {
    throw new Error('No priced, in-stock LCD or battery products were found in the catalog.');
  }

  return {
    products: nextCatalog,
    images: buildCatalogImageMap(nextCatalog),
    workbook,
    sheet,
    productRows,
    columns: { priceCol, totalQtyCol, qtyCol, mainBranchCol, shopCol },
  };
}

function applyCatalogOverrides(catalog) {
  const productRows = new Map(catalog.productRows);
  if (database) {
    const overrides = database.prepare(`
      SELECT product_name, price, stock_quantity FROM catalog_overrides
    `).all();
    overrides.forEach((override) => {
      const product = productRows.get(override.product_name);
      if (!product) return;
      productRows.set(override.product_name, {
        ...product,
        price: Number(override.price),
        stockQuantity: Number(override.stock_quantity),
      });
    });
  }

  const products = new Map();
  productRows.forEach((product) => {
    if (product.stockQuantity <= 0) return;
    products.set(product.name, {
      name: product.name,
      category: product.category,
      price: product.price,
      stockQuantity: product.stockQuantity,
      maxQuantity: null,
    });
  });
  return {
    ...catalog,
    products,
    productRows,
    images: buildCatalogImageMap(products),
  };
}

async function loadCatalog(buffer = null) {
  let source = buffer;
  let sourceName = path.basename(CATALOG_PATH);

  if (!source) {
    source = await getSharedCatalogBuffer();
    if (source) {
      sourceName = 'Vercel Blob';
    } else {
      source = await fs.promises.readFile(CATALOG_PATH);
    }
  }

  const catalog = applyCatalogOverrides(await parseCatalog(source));
  catalogByName = catalog.products;
  catalogRowsByName = catalog.productRows;
  catalogImageMap = catalog.images;
  console.log(`Loaded ${catalogByName.size} catalog products from ${sourceName}.`);
  return catalog;
}

async function loadCatalogWithLocalRecovery() {
  try {
    await loadCatalog();
  } catch (originalError) {
    const backupDirectory = path.join(__dirname, '..', 'pepse-parts-catalog-backups');
    let backupFiles = [];
    try {
      backupFiles = (await fs.promises.readdir(backupDirectory))
        .filter((file) => file.endsWith('.xlsx'))
        .map((file) => path.join(backupDirectory, file))
        .sort((first, second) =>
          fs.statSync(second).mtimeMs - fs.statSync(first).mtimeMs
        );
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }

    for (const backupPath of backupFiles) {
      try {
        const catalog = await parseCatalog(await fs.promises.readFile(backupPath));
        catalogByName = catalog.products;
        catalogImageMap = catalog.images;
        if (!process.env.VERCEL) {
          await fs.promises.copyFile(backupPath, CATALOG_PATH);
        }
        console.warn(`Recovered catalog from backup ${path.basename(backupPath)}.`);
        return;
      } catch (error) {
        console.error(`Catalog backup could not be loaded (${path.basename(backupPath)}):`, error);
      }
    }

    throw originalError;
  }
}

function ensureCatalogReady() {
  if (!catalogInitPromise) {
    catalogInitPromise = loadCatalogWithLocalRecovery().catch((error) => {
      catalogInitPromise = null;
      throw error;
    });
  }
  return catalogInitPromise;
}

function makeWhatsAppUrl(message, number = WHATSAPP_NUMBER) {
  return `https://wa.me/${number}?text=${encodeURIComponent(message)}`;
}

function makePaymentNoticeWhatsAppUrl(orderReference, totalPrice) {
  const message = [
    `مرحبًا، أتممت تحويل قيمة الطلب المرجعي ${orderReference} بإجمالي ${totalPrice} جنيه.`,
    'أرجو مراجعة التحويل وتأكيد استلامه. سأرفق إيصال التحويل هنا.',
  ].join('\n');
  return makeWhatsAppUrl(message, WALLET_TRANSFER_WHATSAPP_NUMBER);
}

async function sendWhatsAppOrderNotification({ orderId, reference, shopName, phone, fulfillmentMethod, paymentMethod, totalPrice }) {
  if (!WHATSAPP_API_TOKEN || !WHATSAPP_PHONE_NUMBER_ID) {
    console.warn('WhatsApp order notifications are waiting for WHATSAPP_API_TOKEN and WHATSAPP_PHONE_NUMBER_ID.');
    return;
  }
  const fulfillmentLabel = fulfillmentMethod === 'pickup' ? 'استلام من المحل' : 'شحن';
  const paymentLabel = paymentMethod === 'wallet_transfer'
    ? 'تحويل محفظة'
    : paymentMethod === 'instapay'
      ? 'إنستا باي'
      : 'الدفع عند الاستلام';
  const message = [
    'طلب جديد على موقع PEPSE PARTS',
    `المرجع: ${reference}`,
    `رقم الطلب الداخلي: ${orderId}`,
    `العميل: ${shopName}`,
    `الهاتف: ${phone}`,
    `طريقة الاستلام: ${fulfillmentLabel}`,
    `طريقة الدفع: ${paymentLabel}`,
    `الإجمالي: ${totalPrice} جنيه`,
  ].join('\n');
  try {
    const apiVersion = process.env.WHATSAPP_API_VERSION || 'v22.0';
    const response = await fetch(
      `https://graph.facebook.com/${apiVersion}/${encodeURIComponent(WHATSAPP_PHONE_NUMBER_ID)}/messages`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${WHATSAPP_API_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          to: ORDER_NOTIFICATION_NUMBER,
          type: 'text',
          text: { preview_url: false, body: message },
        }),
      }
    );
    if (!response.ok) {
      const result = await response.text();
      console.error('WhatsApp order notification failed:', response.status, result);
      return;
    }
    console.info(`WhatsApp order notification sent for reference ${reference}.`);
  } catch (error) {
    console.error('WhatsApp order notification could not be sent:', error);
  }
}

function getFulfillmentMessageLines({
  fulfillmentMethod,
  shippingCompany,
  governorate,
  address,
  landmark,
}) {
  if (fulfillmentMethod === 'pickup') {
    return ['طريقة الاستلام: استلام من المحل', `عنوان الاستلام: ${STORE_PICKUP_ADDRESS}`];
  }

  return [
    'طريقة الاستلام: شحن',
    `شركة الشحن: ${shippingCompany || 'لم تُحدد بعد'}`,
    `المحافظة: ${governorate}`,
    `العنوان: ${address}`,
    ...(landmark ? [`علامة مميزة: ${landmark}`] : []),
  ];
}

function requireAdmin(req, res, next) {
  const expectedPassword = process.env.ADMIN_PASSWORD;
  const authorization = req.get('authorization') || '';
  const match = authorization.match(/^Basic\s+(.+)$/i);
  if (!match) {
    return res.status(401).json({ success: false, error: 'بيانات الدخول غير صحيحة.' });
  }

  let credentials;
  try {
    credentials = Buffer.from(match[1], 'base64').toString('utf8');
  } catch (error) {
    return res.status(401).json({ success: false, error: 'بيانات الدخول غير صحيحة.' });
  }

  const separator = credentials.indexOf(':');
  if (separator < 0) {
    return res.status(401).json({ success: false, error: 'بيانات الدخول غير صحيحة.' });
  }
  const username = credentials.slice(0, separator).trim();
  const password = credentials.slice(separator + 1);
  if (username.toLowerCase() === 'admin') {
    let passwordMatches = false;
    let hasStoredPassword = false;
    if (database) {
      const storedAdminPassword = database.prepare(`
        SELECT password_salt, password_hash FROM admin_password WHERE id = 1
      `).get();
      if (storedAdminPassword) {
        hasStoredPassword = true;
        const suppliedHash = crypto.scryptSync(password, storedAdminPassword.password_salt, 64);
        const expectedHash = Buffer.from(storedAdminPassword.password_hash, 'hex');
        passwordMatches = suppliedHash.length === expectedHash.length &&
          crypto.timingSafeEqual(suppliedHash, expectedHash);
      }
    }
    if (!hasStoredPassword && !passwordMatches) {
      if (!expectedPassword) {
        return res.status(503).json({ success: false, error: 'لوحة الطلبات غير مفعّلة بعد.' });
      }
      const supplied = Buffer.from(password);
      const expected = Buffer.from(expectedPassword);
      passwordMatches = supplied.length === expected.length &&
        crypto.timingSafeEqual(supplied, expected);
    }
    if (!passwordMatches) {
      return res.status(401).json({ success: false, error: 'بيانات الدخول غير صحيحة.' });
    }
    req.adminUser = {
      username: 'admin',
      role: 'admin',
      permissions: ['orders', 'order_updates', 'catalog', 'coupons'],
    };
    return next();
  }

  if (!database) {
    return res.status(503).json({ success: false, error: 'قاعدة بيانات المستخدمين غير متاحة.' });
  }
  const normalizedUsername = normalizeAdminUsername(username);
  const account = normalizedUsername
    ? database.prepare(`
      SELECT username, password_salt, password_hash, permissions_json
      FROM admin_users WHERE username_key = ?
    `).get(normalizedUsername.key)
    : null;
  if (!account || !account.password_salt || !account.password_hash) {
    return res.status(401).json({ success: false, error: 'بيانات الدخول غير صحيحة.' });
  }
  const suppliedHash = crypto.scryptSync(password, account.password_salt, 64);
  const expectedHash = Buffer.from(account.password_hash, 'hex');
  if (suppliedHash.length !== expectedHash.length ||
    !crypto.timingSafeEqual(suppliedHash, expectedHash)) {
    return res.status(401).json({ success: false, error: 'بيانات الدخول غير صحيحة.' });
  }

  let permissions;
  try {
    permissions = JSON.parse(account.permissions_json);
  } catch (error) {
    console.error(`Invalid permissions stored for admin user ${account.username}.`, error);
    permissions = [];
  }
  req.adminUser = {
    username: account.username,
    role: 'staff',
    permissions: Array.isArray(permissions) ? permissions : [],
  };
  next();
}

function requireRootAdmin(req, res, next) {
  if (!req.adminUser || req.adminUser.role !== 'admin') {
    return res.status(403).json({ success: false, error: 'هذه العملية متاحة للأدمن فقط.' });
  }
  next();
}

function requirePermission(permission) {
  return (req, res, next) => {
    if (!req.adminUser || !req.adminUser.permissions.includes(permission)) {
      return res.status(403).json({ success: false, error: 'ليس لديك صلاحية تنفيذ هذه العملية.' });
    }
    next();
  };
}

function normalizeAdminUsername(value) {
  if (typeof value !== 'string') return null;
  const username = value.normalize('NFKC').trim();
  if (username.length < 3 || username.length > 40 ||
    !/^[\p{L}\p{N}][\p{L}\p{N}_.@ -]{2,39}$/u.test(username)) {
    return null;
  }
  return { username, key: username.toLowerCase() };
}

function createPasswordHash(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  return {
    salt,
    hash: crypto.scryptSync(password, salt, 64).toString('hex'),
  };
}

function validateStaffPermissions(value) {
  const available = new Set(['orders', 'order_updates', 'catalog', 'coupons']);
  if (!Array.isArray(value) || value.some((permission) => !available.has(permission))) {
    return null;
  }
  const permissions = [...new Set(value)];
  if (permissions.includes('order_updates') && !permissions.includes('orders')) {
    permissions.push('orders');
  }
  return permissions;
}

function createSetupToken() {
  const token = crypto.randomBytes(32).toString('hex');
  return {
    token,
    hash: crypto.createHash('sha256').update(token).digest('hex'),
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
  };
}

app.get('/api/admin/login-users', (req, res) => {
  const users = process.env.ADMIN_PASSWORD ? [{ username: 'admin' }] : [];
  if (database) {
    const staffUsers = database.prepare(`
      SELECT username FROM admin_users ORDER BY username COLLATE NOCASE
    `).all();
    users.push(...staffUsers);
  }
  res.set('Cache-Control', 'no-store');
  res.json({ success: true, users });
});

app.post('/api/admin/users/activate', (req, res) => {
  if (!database) {
    return res.status(503).json({ success: false, error: 'قاعدة بيانات المستخدمين غير متاحة.' });
  }
  const username = normalizeAdminUsername(req.body && req.body.username);
  const setupToken = typeof (req.body && req.body.setupToken) === 'string'
    ? req.body.setupToken.trim()
    : '';
  const password = typeof (req.body && req.body.password) === 'string'
    ? req.body.password
    : '';
  if (!username || username.key === 'admin' || !/^[a-f0-9]{64}$/i.test(setupToken)) {
    return res.status(400).json({ success: false, error: 'اسم المستخدم أو رمز التفعيل غير صالح.' });
  }
  if (!password) {
    return res.status(400).json({ success: false, error: 'اكتب كلمة مرور غير فارغة.' });
  }

  const account = database.prepare(`
    SELECT setup_token_hash, setup_expires_at, password_hash
    FROM admin_users WHERE username_key = ?
  `).get(username.key);
  const submittedTokenHash = crypto.createHash('sha256').update(setupToken).digest('hex');
  if (!account || account.password_hash || !account.setup_token_hash ||
    account.setup_expires_at < new Date().toISOString() ||
    !/^[a-f0-9]{64}$/i.test(account.setup_token_hash) ||
    !crypto.timingSafeEqual(Buffer.from(account.setup_token_hash, 'hex'), Buffer.from(submittedTokenHash, 'hex'))) {
    return res.status(400).json({ success: false, error: 'رمز التفعيل غير صحيح أو منتهي الصلاحية.' });
  }

  const passwordHash = createPasswordHash(password);
  const activationResult = database.prepare(`
    UPDATE admin_users
    SET password_salt = ?, password_hash = ?, setup_token_hash = NULL, setup_expires_at = NULL
    WHERE username_key = ? AND password_hash IS NULL AND setup_token_hash = ?
      AND setup_expires_at >= ?
  `).run(
    passwordHash.salt,
    passwordHash.hash,
    username.key,
    account.setup_token_hash,
    new Date().toISOString()
  );
  if (!activationResult.changes) {
    return res.status(400).json({ success: false, error: 'رمز التفعيل غير صحيح أو منتهي الصلاحية.' });
  }
  res.json({ success: true, message: 'تم تفعيل الحساب. يمكنك الآن تسجيل الدخول.' });
});

app.get('/api/admin/session', requireAdmin, (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ success: true, user: req.adminUser });
});

app.post('/api/admin/me/password', requireAdmin, (req, res) => {
  const password = typeof (req.body && req.body.password) === 'string' ? req.body.password : '';
  if (!password) {
    return res.status(400).json({ success: false, error: 'اكتب كلمة مرور جديدة غير فارغة.' });
  }
  if (!database) {
    return res.status(503).json({ success: false, error: 'قاعدة البيانات غير متاحة.' });
  }
  const passwordHash = createPasswordHash(password);
  if (req.adminUser.role === 'admin') {
    database.prepare(`
      INSERT INTO admin_password (id, password_salt, password_hash, updated_at)
      VALUES (1, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        password_salt = excluded.password_salt,
        password_hash = excluded.password_hash,
        updated_at = excluded.updated_at
    `).run(passwordHash.salt, passwordHash.hash, new Date().toISOString());
  } else {
    database.prepare(`
      UPDATE admin_users SET password_salt = ?, password_hash = ? WHERE username_key = ?
    `).run(passwordHash.salt, passwordHash.hash, req.adminUser.username.toLowerCase());
  }
  res.json({ success: true });
});

app.get('/api/admin/users', requireAdmin, requireRootAdmin, (req, res) => {
  if (!database) {
    return res.status(503).json({ success: false, error: 'قاعدة بيانات المستخدمين غير متاحة.' });
  }
  const users = database.prepare(`
    SELECT username, permissions_json, password_hash IS NOT NULL AS activated,
      setup_expires_at, created_at
    FROM admin_users ORDER BY username COLLATE NOCASE
  `).all().map((user) => {
    let permissions = [];
    try {
      permissions = JSON.parse(user.permissions_json);
    } catch (error) {
      console.error(`Invalid permissions stored for admin user ${user.username}.`, error);
    }
    return { ...user, permissions: Array.isArray(permissions) ? permissions : [] };
  });
  res.set('Cache-Control', 'no-store');
  res.json({ success: true, users });
});

app.post('/api/admin/users', requireAdmin, requireRootAdmin, (req, res) => {
  if (!database) {
    return res.status(503).json({ success: false, error: 'قاعدة بيانات المستخدمين غير متاحة.' });
  }
  const username = normalizeAdminUsername(req.body && req.body.username);
  const permissions = validateStaffPermissions(req.body && req.body.permissions);
  if (!username || username.key === 'admin' || !permissions) {
    return res.status(400).json({ success: false, error: 'اسم المستخدم أو الصلاحيات غير صالحة.' });
  }
  const setupToken = createSetupToken();
  try {
    database.prepare(`
      INSERT INTO admin_users
        (username_key, username, permissions_json, setup_token_hash, setup_expires_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      username.key,
      username.username,
      JSON.stringify(permissions),
      setupToken.hash,
      setupToken.expiresAt,
      new Date().toISOString()
    );
    res.status(201).json({
      success: true,
      user: { username: username.username, permissions },
      setupToken: setupToken.token,
      setupExpiresAt: setupToken.expiresAt,
    });
  } catch (error) {
    if (error.message && error.message.includes('UNIQUE constraint failed: admin_users.username_key')) {
      return res.status(409).json({ success: false, error: 'اسم المستخدم موجود بالفعل.' });
    }
    console.error('Admin user could not be created:', error);
    res.status(500).json({ success: false, error: 'تعذر إنشاء حساب المستخدم.' });
  }
});

app.post('/api/admin/users/:username/invite', requireAdmin, requireRootAdmin, (req, res) => {
  if (!database) {
    return res.status(503).json({ success: false, error: 'قاعدة بيانات المستخدمين غير متاحة.' });
  }
  const username = normalizeAdminUsername(req.params.username);
  if (!username || username.key === 'admin') {
    return res.status(400).json({ success: false, error: 'اسم المستخدم غير صالح.' });
  }
  const account = database.prepare('SELECT username FROM admin_users WHERE username_key = ?')
    .get(username.key);
  if (!account) return res.status(404).json({ success: false, error: 'المستخدم غير موجود.' });
  const setupToken = createSetupToken();
  database.prepare(`
    UPDATE admin_users
    SET password_salt = NULL, password_hash = NULL, setup_token_hash = ?, setup_expires_at = ?
    WHERE username_key = ?
  `).run(setupToken.hash, setupToken.expiresAt, username.key);
  res.json({
    success: true,
    user: { username: account.username },
    setupToken: setupToken.token,
    setupExpiresAt: setupToken.expiresAt,
  });
});

app.delete('/api/admin/users/:username', requireAdmin, requireRootAdmin, (req, res) => {
  if (!database) {
    return res.status(503).json({ success: false, error: 'قاعدة بيانات المستخدمين غير متاحة.' });
  }
  const username = normalizeAdminUsername(req.params.username);
  if (!username || username.key === 'admin') {
    return res.status(400).json({ success: false, error: 'اسم المستخدم غير صالح.' });
  }
  const result = database.prepare('DELETE FROM admin_users WHERE username_key = ?')
    .run(username.key);
  if (!result.changes) return res.status(404).json({ success: false, error: 'المستخدم غير موجود.' });
  res.json({ success: true });
});

app.get('/api/catalog', async (req, res) => {
  try {
    await refreshSharedCatalog();

    res.set('Cache-Control', 'no-store');
    const origin = req.get('origin');
    if (origin && /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/i.test(origin)) {
      res.set('Access-Control-Allow-Origin', origin);
    }
    res.json({
      success: true,
      products: Array.from(catalogByName.values(), ({ name, category, price, maxQuantity }) => ({
        name,
        category,
        price,
        maxQuantity,
        imageUrl: catalogImageMap.get(name) || null,
      })),
    });
  } catch (error) {
    console.error('Catalog could not be refreshed:', error);
    res.status(503).json({ success: false, error: 'تعذر تحميل الكتالوج الآن. حاول مرة أخرى لاحقًا.' });
  }
});

app.post('/api/catalog/check-stock', async (req, res) => {
  if (catalogUpdateInProgress) {
    return res.status(503).json({
      success: false,
      error: 'الكتالوج قيد التحديث الآن. حاول بعد لحظات.',
    });
  }
  if (!database) {
    return res.status(503).json({
      success: false,
      error: 'تعذر التحقق من التوافر الآن. حاول مرة أخرى لاحقًا.',
    });
  }

  try {
    await refreshSharedCatalog();
  } catch (error) {
    console.error('Catalog could not be refreshed before availability check:', error);
    return res.status(503).json({
      success: false,
      error: 'تعذر التحقق من التوافر الآن. حاول مرة أخرى لاحقًا.',
    });
  }
  if (catalogUpdateInProgress) {
    return res.status(503).json({
      success: false,
      error: 'الكتالوج قيد التحديث الآن. حاول بعد لحظات.',
    });
  }

  const parsed = parseCatalogQuantities(req.body && req.body.items);
  if (parsed.error) {
    return res.status(400).json({ success: false, error: parsed.error });
  }

  try {
    const unavailableItems = getUnavailableCatalogItems(parsed.quantitiesByName);
    res.set('Cache-Control', 'no-store');
    res.json({ success: true, available: unavailableItems.length === 0 });
  } catch (error) {
    console.error('Catalog availability could not be checked:', error);
    res.status(503).json({
      success: false,
      error: 'تعذر التحقق من التوافر الآن. حاول مرة أخرى لاحقًا.',
    });
  }
});

app.post('/api/coupons/validate', async (req, res) => {
  if (!database) {
    return res.status(503).json({
      success: false,
      error: 'التحقق من قسائم الشراء غير متاح الآن.',
    });
  }

  try {
    await refreshSharedCatalog();
  } catch (error) {
    console.error('Catalog could not be refreshed before coupon validation:', error);
    return res.status(503).json({
      success: false,
      error: 'تعذر التحقق من أسعار الأصناف الآن. حاول مرة أخرى لاحقًا.',
    });
  }

  const pricedItems = getPricedCatalogItems(req.body && req.body.items);
  if (pricedItems.error) {
    return res.status(400).json({ success: false, error: pricedItems.error });
  }

  const subtotal = roundCurrency(pricedItems.items.reduce(
    (total, item) => total + item.unitPrice * item.quantity,
    0
  ));
  try {
    const result = getCouponDiscount(req.body && req.body.code, subtotal, pricedItems.items);
    if (result.error) {
      return res.status(400).json({
        success: false,
        error: result.error,
        ...(result.code ? { code: result.code } : {}),
      });
    }

    res.set('Cache-Control', 'no-store');
    res.json({
      success: true,
      couponCode: result.coupon.code,
      discountType: result.coupon.discountType,
      discountValue: result.coupon.discountValue,
      subtotal,
      discountAmount: result.discountAmount,
      totalPrice: result.totalPrice,
    });
  } catch (error) {
    console.error('Coupon could not be validated:', error);
    res.status(500).json({ success: false, error: 'تعذر التحقق من القسيمة الآن.' });
  }
});

app.post('/api/order', async (req, res) => {
  const body = req.body || {};
  const type = body.type === undefined || body.type === 'contact' ? 'contact' : body.type;
  if (type === 'catalog_order') {
    if (catalogUpdateInProgress) {
      return res.status(503).json({
        success: false,
        error: 'الكتالوج قيد التحديث الآن. حاول بعد لحظات.',
      });
    }
    if (!database) {
      return res.status(503).json({
        success: false,
        error: 'تعذر تسجيل الطلب والتحقق من التوافر الآن. حاول مرة أخرى لاحقًا.',
      });
    }
    try {
      await refreshSharedCatalog();
    } catch (error) {
      console.error('Catalog could not be refreshed before order validation:', error);
      return res.status(503).json({
        success: false,
        error: 'تعذر التحقق من أصناف الكتالوج الآن. حاول مرة أخرى لاحقًا.',
      });
    }
    if (catalogUpdateInProgress) {
      return res.status(503).json({
        success: false,
        error: 'الكتالوج قيد التحديث الآن. حاول بعد لحظات.',
      });
    }
  }
  if (!['catalog_order', 'contact'].includes(type)) {
    return res.status(400).json({ success: false, error: 'نوع الطلب غير صالح.' });
  }
  if (!database) {
    return res.status(503).json({
      success: false,
      error: 'تسجيل الطلبات غير متاح على هذه الاستضافة قبل ربط قاعدة بيانات دائمة.',
    });
  }
  const shopName = typeof body.shopName === 'string' ? body.shopName.trim() : '';
  const phone = typeof body.phone === 'string' ? body.phone.trim() : '';

  if (!isNonEmptyString(shopName, 120) || !isNonEmptyString(phone, 40)) {
    return res.status(400).json({ success: false, error: 'أدخل الاسم ورقم الهاتف بشكل صحيح.' });
  }

  let requestType = null;
  let details = '';
  let items = [];
  let subtotal = 0;
  let coupon = null;
  let discountAmount = 0;
  let totalPrice = 0;
  let paymentMethod = null;
  let fulfillmentMethod = 'shipping';
  let shippingCompany = null;
  let deliveryGovernorate = null;
  let deliveryAddress = null;
  let deliveryLandmark = null;

  if (type === 'catalog_order') {
    const pricedItems = getPricedCatalogItems(body.items);
    if (pricedItems.error) {
      return res.status(400).json({ success: false, error: pricedItems.error });
    }
    items = pricedItems.items;
    subtotal = roundCurrency(items.reduce(
      (total, item) => total + item.unitPrice * item.quantity,
      0
    ));
    totalPrice = subtotal;
    if (body.couponCode !== undefined && body.couponCode !== null) {
      try {
        const result = getCouponDiscount(body.couponCode, subtotal, items);
        if (result.error) {
          return res.status(body.action === 'confirm' ? 409 : 400).json({
            success: false,
            error: result.error,
            ...(result.code ? { code: result.code } : {}),
          });
        }
        coupon = result.coupon;
        discountAmount = result.discountAmount;
        totalPrice = result.totalPrice;
      } catch (error) {
        console.error('Coupon could not be checked for an order:', error);
        return res.status(500).json({ success: false, error: 'تعذر التحقق من القسيمة الآن.' });
      }
    }
    paymentMethod = body.paymentMethod;
    fulfillmentMethod = body.fulfillmentMethod === undefined ? 'shipping' : body.fulfillmentMethod;
    shippingCompany = typeof body.shippingCompany === 'string' ? body.shippingCompany.trim() : '';
    deliveryGovernorate = typeof body.governorate === 'string' ? body.governorate.trim() : '';
    deliveryAddress = typeof body.address === 'string' ? body.address.trim() : '';
    deliveryLandmark = typeof body.landmark === 'string' ? body.landmark.trim() : '';
    if (!['cash_on_delivery', 'instapay', 'wallet_transfer'].includes(paymentMethod)) {
      return res.status(400).json({ success: false, error: 'اختر طريقة دفع صحيحة.' });
    }
    if (!['shipping', 'pickup'].includes(fulfillmentMethod)) {
      return res.status(400).json({ success: false, error: 'اختر طريقة استلام صحيحة.' });
    }
    if (fulfillmentMethod === 'shipping' && paymentMethod === 'cash_on_delivery') {
      return res.status(400).json({
        success: false,
        error: 'الدفع عند الاستلام متاح للاستلام من المحل فقط. اختر إنستا باي أو تحويل محفظة للشحن.',
      });
    }
    if (shippingCompany.length > 120 || deliveryLandmark.length > 160) {
      return res.status(400).json({ success: false, error: 'بيانات الشحن أطول من الحد المسموح.' });
    }
    if (fulfillmentMethod === 'shipping') {
      if (!isNonEmptyString(shippingCompany, 120)) {
        return res.status(400).json({ success: false, error: 'أدخل اسم شركة الشحن.' });
      }
      if (!EGYPT_GOVERNORATES.has(deliveryGovernorate)) {
        return res.status(400).json({ success: false, error: 'اختر المحافظة من القائمة.' });
      }
      if (!isNonEmptyString(deliveryAddress, 500)) {
        return res.status(400).json({ success: false, error: 'أدخل العنوان بالتفصيل.' });
      }
    }
    if (fulfillmentMethod === 'pickup') {
      shippingCompany = '';
      deliveryGovernorate = '';
      deliveryAddress = '';
      deliveryLandmark = '';
    }
    shippingCompany = shippingCompany || null;
    deliveryGovernorate = deliveryGovernorate || null;
    deliveryAddress = deliveryAddress || null;
    deliveryLandmark = deliveryLandmark || null;
    details = coupon
      ? `قسيمة ${coupon.code}: خصم ${discountAmount} جنيه. الإجمالي بعد الخصم: ${totalPrice} جنيه.`
      : 'السعر موحد؛ يمكن مراجعة السعر والتوافر مع فريق المبيعات.';
  } else {
    requestType = body.requestType;
    if (!['استفسار', 'شكوى'].includes(requestType) ||
      !isNonEmptyString(body.details, 4000)) {
      return res.status(400).json({ success: false, error: 'أدخل نوع الرسالة وتفاصيلها.' });
    }
    details = body.details.trim();
  }

  if (type === 'catalog_order' && body.action === 'create') {
    const trackingToken = crypto.randomBytes(32).toString('hex');
    const trackingTokenHash = crypto.createHash('sha256').update(trackingToken).digest('hex');
    const reference = crypto.randomBytes(5).toString('hex').toUpperCase();
    const createdAt = new Date().toISOString();
    let orderId;

    try {
      database.exec('BEGIN IMMEDIATE');
      let transactionOpen = true;
      try {
        const unavailableItems = getUnavailableCatalogItems(
          new Map(items.map((item) => [item.name, item.quantity]))
        );
        if (unavailableItems.length) {
          database.exec('ROLLBACK');
          transactionOpen = false;
          return res.status(409).json({
            success: false,
            error: 'الكمية المطلوبة لم تعد متاحة. عدّل الكمية وأعد المحاولة.',
          });
        }

        if (coupon) {
          const latestCoupon = getCouponDiscount(coupon.code, subtotal, items);
          if (latestCoupon.error ||
            latestCoupon.discountAmount !== discountAmount ||
            latestCoupon.totalPrice !== totalPrice) {
            database.exec('ROLLBACK');
            transactionOpen = false;
            return res.status(409).json({
              success: false,
              error: 'القسيمة لم تعد سارية أو تغيرت قيمتها. تحقق منها ثم أعد المحاولة.',
              code: 'COUPON_INVALID',
            });
          }
        }

        const result = database.prepare(`
          INSERT INTO orders (
            type, shop_name, phone, request_type, details, items_json, coupon_code,
            discount_amount, total_price, reference, status, fulfillment_status,
            tracking_token_hash, status_updated_at, payment_method, fulfillment_method,
            shipping_company, delivery_governorate, delivery_address, delivery_landmark,
            payment_status, created_at
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', 'preparing', ?, ?, ?, ?, ?, ?, ?, ?, 'unpaid', ?)
        `).run(
          type,
          shopName,
          phone,
          requestType,
          details,
          JSON.stringify(items),
          coupon ? coupon.code : null,
          discountAmount,
          totalPrice,
          reference,
          trackingTokenHash,
          createdAt,
          paymentMethod,
          fulfillmentMethod,
          shippingCompany,
          deliveryGovernorate,
          deliveryAddress,
          deliveryLandmark || null,
          createdAt
        );
        orderId = Number(result.lastInsertRowid);
        database.exec('COMMIT');
        transactionOpen = false;
      } catch (error) {
        if (transactionOpen) database.exec('ROLLBACK');
        throw error;
      }

      sendWhatsAppOrderNotification({
        orderId,
        reference,
        shopName,
        phone,
        fulfillmentMethod,
        paymentMethod,
        totalPrice,
      }).catch((error) => {
        console.error('WhatsApp order notification worker failed:', error);
      });

      const paymentLabel = paymentMethod === 'instapay'
        ? 'إنستا باي يدوي'
        : paymentMethod === 'wallet_transfer'
          ? 'تحويل محفظة'
          : 'الدفع عند الاستلام';
      const message = [
        `طلب رقم: ${orderId}`,
        `مرجع الطلب: ${reference}`,
        'طلب شراء من كتالوج PEPSE PARTS',
        `الاسم: ${shopName}`,
        `رقم الهاتف: ${phone}`,
        ...getFulfillmentMessageLines({
          fulfillmentMethod,
          shippingCompany,
          governorate: deliveryGovernorate,
          address: deliveryAddress,
          landmark: deliveryLandmark,
        }),
        `طريقة الدفع: ${paymentLabel}`,
        ...items.map((item, index) =>
          `${index + 1}. ${item.name} - الكمية: ${item.quantity} - سعر القطعة: ${item.unitPrice} جنيه`
        ),
        `إجمالي الأصناف قبل الخصم: ${subtotal} جنيه`,
        ...(coupon
          ? [`قسيمة الشراء: ${coupon.code}`, `قيمة الخصم: ${discountAmount} جنيه`]
          : []),
        `الإجمالي بعد الخصم: ${totalPrice} جنيه`,
        'حالة الطلب: قيد التجهيز.',
      ].join('\n');
      const walletTransferMessage = [
        `السلام عليكم، أنا ${shopName}.`,
        `رقم الهاتف: ${phone}`,
        `رقم الطلب: ${orderId}`,
        `إجمالي الطلب بعد الخصم: ${totalPrice} جنيه.`,
        'من فضلكم أرسلوا لي رقم المحفظة لتحويل إجمالي قيمة الطلب.',
      ].join('\n');

      res.set('Cache-Control', 'no-store');
      return res.status(201).json({
        success: true,
        orderId,
        reference,
        trackingUrl: `/track.html?token=${trackingToken}`,
        whatsappUrl: makeWhatsAppUrl(message),
        ...(paymentMethod === 'wallet_transfer'
          ? {
            walletTransferWhatsAppUrl: makeWhatsAppUrl(
              walletTransferMessage,
              WALLET_TRANSFER_WHATSAPP_NUMBER
            ),
          }
          : {}),
      });
    } catch (error) {
      console.error('Catalog order could not be saved:', error);
      return res.status(500).json({
        success: false,
        error: 'تعذر تسجيل الطلب. لم يتم فتح واتساب؛ حاول مرة أخرى.',
      });
    }
  }

  if (type === 'catalog_order' && body.action === 'prepare') {
    try {
      if (getUnavailableCatalogItems(new Map(items.map((item) => [item.name, item.quantity]))).length) {
        return res.status(409).json({
          success: false,
          error: 'الكمية المطلوبة غير متاحة حاليًا. قلل الكمية وحاول مرة أخرى.',
        });
      }
    } catch (error) {
      console.error('Catalog availability could not be checked before preparing order:', error);
      return res.status(503).json({
        success: false,
        error: 'تعذر التحقق من التوافر الآن. حاول مرة أخرى لاحقًا.',
      });
    }

    const reference = crypto.randomBytes(5).toString('hex').toUpperCase();
    const paymentLabel = paymentMethod === 'instapay'
      ? 'إنستا باي يدوي - بانتظار مراجعة التحويل'
      : paymentMethod === 'wallet_transfer'
        ? 'تحويل محفظة - بانتظار رقم المحفظة من المبيعات'
        : 'الدفع عند الاستلام';
    const message = [
      `مرجع الطلب: ${reference}`,
      'طلب شراء من كتالوج PEPSE PARTS',
      `الاسم: ${shopName}`,
      `رقم الهاتف: ${phone}`,
      ...getFulfillmentMessageLines({
        fulfillmentMethod,
        shippingCompany,
        governorate: deliveryGovernorate,
        address: deliveryAddress,
        landmark: deliveryLandmark,
      }),
      `طريقة الدفع: ${paymentLabel}`,
      ...items.map((item, index) =>
        `${index + 1}. ${item.name} - الكمية: ${item.quantity} - سعر القطعة: ${item.unitPrice} جنيه`
      ),
      `إجمالي الأصناف قبل الخصم: ${subtotal} جنيه`,
      ...(coupon
        ? [`قسيمة الشراء: ${coupon.code}`, `قيمة الخصم: ${discountAmount} جنيه`]
        : []),
      `الإجمالي بعد الخصم: ${totalPrice} جنيه.`,
      ...(paymentMethod === 'instapay' || paymentMethod === 'wallet_transfer'
        ? ['لا يُعد الطلب مدفوعًا حتى تراجع المبيعات التحويل.']
        : []),
      'إذا كان السعر غير مناسب، يرجى طلب مراجعته من فريق المبيعات.',
      'التوافر النهائي بحاجة إلى التأكيد.',
    ].join('\n');

    return res.json({
      success: true,
      reference,
      whatsappUrl: makeWhatsAppUrl(message),
    });
  }

  if (type === 'catalog_order' &&
    (body.action !== 'confirm' || !/^[A-F0-9]{10}$/.test(body.reference || ''))) {
    return res.status(400).json({ success: false, error: 'ابدأ إرسال الطلب عبر واتساب أولًا.' });
  }

  try {
    let orderId = Date.now();
    if (database) {
      if (type === 'catalog_order') {
        database.exec('BEGIN IMMEDIATE');
        let transactionOpen = true;
        try {
          const existingOrder = database.prepare(`
            SELECT id, shop_name, phone, items_json, reference, status, payment_method,
              fulfillment_method, shipping_company, delivery_governorate, delivery_address,
              delivery_landmark, coupon_code, discount_amount, total_price
            FROM orders
            WHERE reference = ?
          `).get(body.reference);

          if (existingOrder) {
            const matchesRequest = existingOrder.shop_name === shopName &&
              existingOrder.phone === phone &&
              existingOrder.payment_method === paymentMethod &&
              existingOrder.fulfillment_method === fulfillmentMethod &&
              existingOrder.shipping_company === shippingCompany &&
              existingOrder.delivery_governorate === deliveryGovernorate &&
              existingOrder.delivery_address === deliveryAddress &&
              existingOrder.delivery_landmark === deliveryLandmark &&
              existingOrder.coupon_code === (coupon ? coupon.code : null) &&
              roundCurrency(existingOrder.discount_amount) === discountAmount &&
              roundCurrency(existingOrder.total_price) === totalPrice &&
              catalogOrderItemsMatch(existingOrder.items_json, items);
            if (!matchesRequest || existingOrder.status === 'cancelled') {
              database.exec('ROLLBACK');
              transactionOpen = false;
              return res.status(409).json({
                success: false,
                error: 'تعذر تسجيل الطلب. ابدأ طلبًا جديدًا أو تواصل مع المبيعات.',
              });
            }
            orderId = Number(existingOrder.id);
          } else {
            const unavailableItems = getUnavailableCatalogItems(
              new Map(items.map((item) => [item.name, item.quantity]))
            );
            if (unavailableItems.length) {
              database.exec('ROLLBACK');
              transactionOpen = false;
              return res.status(409).json({
                success: false,
                error: 'الكمية المطلوبة لم تعد متاحة. عدّل الكمية وأعد إرسال الطلب.',
              });
            }

            if (coupon) {
              const latestCoupon = getCouponDiscount(coupon.code, subtotal, items);
              if (latestCoupon.error ||
                latestCoupon.discountAmount !== discountAmount ||
                latestCoupon.totalPrice !== totalPrice) {
                database.exec('ROLLBACK');
                transactionOpen = false;
                return res.status(409).json({
                  success: false,
                  error: 'القسيمة لم تعد سارية أو تغيرت قيمتها. تحقق منها ثم أعد إرسال الطلب.',
                  code: 'COUPON_INVALID',
                });
              }
            }

            const result = database.prepare(`
              INSERT INTO orders (
                type, shop_name, phone, request_type, details, items_json, coupon_code,
                discount_amount, total_price, reference, payment_method, fulfillment_method,
                shipping_company, delivery_governorate, delivery_address, delivery_landmark,
                payment_status, created_at
              )
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unpaid', ?)
            `).run(
              type,
              shopName,
              phone,
              requestType,
              details,
              JSON.stringify(items),
              coupon ? coupon.code : null,
              discountAmount,
              totalPrice,
              body.reference,
              paymentMethod,
              fulfillmentMethod,
              shippingCompany,
              deliveryGovernorate,
              deliveryAddress,
              deliveryLandmark || null,
              new Date().toISOString()
            );
            orderId = Number(result.lastInsertRowid);
          }

          database.exec('COMMIT');
          transactionOpen = false;
        } catch (error) {
          if (transactionOpen) database.exec('ROLLBACK');
          throw error;
        }
      } else {
        const result = database.prepare(`
          INSERT INTO orders (type, shop_name, phone, request_type, details, items_json, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(
          type,
          shopName,
          phone,
          requestType,
          details,
          JSON.stringify(items),
          new Date().toISOString()
        );
        orderId = Number(result.lastInsertRowid);
      }
    }

    const message = type === 'catalog_order'
      ? [
          `طلب رقم: ${orderId}`,
          `مرجع واتساب: ${body.reference}`,
          'طلب شراء من كتالوج PEPSE PARTS',
          `الاسم: ${shopName}`,
          `رقم الهاتف: ${phone}`,
          ...getFulfillmentMessageLines({
            fulfillmentMethod,
            shippingCompany,
            governorate: deliveryGovernorate,
            address: deliveryAddress,
            landmark: deliveryLandmark,
          }),
          `طريقة الدفع: ${
            paymentMethod === 'instapay'
              ? 'إنستا باي يدوي'
              : paymentMethod === 'wallet_transfer'
                ? 'تحويل محفظة'
                : 'الدفع عند الاستلام'
          }`,
          ...items.map((item, index) =>
            `${index + 1}. ${item.name} - الكمية: ${item.quantity} - سعر القطعة: ${item.unitPrice} جنيه`
          ),
          `إجمالي الأصناف قبل الخصم: ${subtotal} جنيه`,
          ...(coupon
            ? [`قسيمة الشراء: ${coupon.code}`, `قيمة الخصم: ${discountAmount} جنيه`]
            : []),
          `الإجمالي بعد الخصم: ${totalPrice} جنيه.`,
          ...(paymentMethod === 'instapay' || paymentMethod === 'wallet_transfer'
            ? ['حالة الدفع: بانتظار مراجعة المبيعات للتحويل.']
            : []),
          'السعر موحد، ويمكن طلب مراجعته من فريق المبيعات.',
          'التوافر النهائي بحاجة إلى التأكيد.',
        ].join('\n')
      : [
          `رقم الرسالة: ${orderId}`,
          `نوع الرسالة: ${requestType}`,
          `الاسم: ${shopName}`,
          `رقم الهاتف: ${phone}`,
          `التفاصيل: ${details}`,
        ].join('\n');

    res.status(201).json({
      success: true,
      orderId,
      ...(type === 'contact' ? { whatsappUrl: makeWhatsAppUrl(message) } : {}),
    });
  } catch (error) {
    console.error('Order could not be saved:', error);
    res.status(500).json({ success: false, error: 'تعذر حفظ الطلب. حاول مرة أخرى لاحقًا.' });
  }
});

app.get('/api/admin/orders', requireAdmin, requirePermission('orders'), (req, res) => {
  if (!database) {
    return res.status(503).json({
      success: false,
      error: 'قاعدة بيانات دائمة غير متاحة؛ لم يتم تحميل الطلبات.',
    });
  }
  try {
    const rows = database.prepare(`
      SELECT id, type, shop_name, phone, request_type, details, items_json, reference, status,
        fulfillment_status, status_updated_at,
        payment_method, fulfillment_method, shipping_company, delivery_governorate,
        delivery_address, delivery_landmark, payment_status, coupon_code,
        discount_amount, total_price, modification_log, modification_note, created_at,
        EXISTS (
          SELECT 1 FROM order_labels WHERE order_labels.order_id = orders.id
        ) AS has_shipping_label
      FROM orders
      ORDER BY id DESC
      LIMIT 300
    `).all();
    const orders = rows.map((row) => ({
      ...row,
      items: JSON.parse(row.items_json),
      items_json: undefined,
    }));
    res.set('Cache-Control', 'no-store');
    res.json({ success: true, orders });
  } catch (error) {
    console.error('Orders could not be loaded:', error);
    res.status(500).json({ success: false, error: 'تعذر تحميل الطلبات.' });
  }
});

app.post('/api/orders/lookup', (req, res) => {
  const key = req.ip || req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const attempt = orderLookupAttempts.get(key) || { count: 0, resetAt: now + 10 * 60_000 };
  if (now >= attempt.resetAt) {
    attempt.count = 0;
    attempt.resetAt = now + 10 * 60_000;
  }
  attempt.count += 1;
  orderLookupAttempts.set(key, attempt);
  if (attempt.count > 8) {
    res.set('Retry-After', String(Math.ceil((attempt.resetAt - now) / 1000)));
    return res.status(429).json({
      success: false,
      error: 'محاولات كثيرة للتحقق من الطلب. حاول مرة أخرى بعد عدة دقائق.',
    });
  }
  if (!database) {
    return res.status(503).json({
      success: false,
      error: 'خدمة متابعة الطلبات غير متاحة الآن.',
    });
  }

  const orderReference = typeof (req.body && req.body.orderReference) === 'string'
    ? req.body.orderReference.trim().toUpperCase()
    : '';
  const phone = typeof (req.body && req.body.phone) === 'string'
    ? normalizePhoneNumber(req.body.phone)
    : '';
  if (!/^[A-F0-9]{10}$/.test(orderReference) || phone.length < 10 || phone.length > 15) {
    return res.status(400).json({ success: false, error: 'أدخل مرجع الطلب ورقم الهاتف المستخدم عند الطلب.' });
  }

  try {
    const order = database.prepare(`
      SELECT id, reference, phone, fulfillment_status, fulfillment_method, payment_method, payment_status,
        items_json, total_price, created_at, status_updated_at, modification_log, modification_note,
        EXISTS (
          SELECT 1 FROM order_labels WHERE order_labels.order_id = orders.id
        ) AS has_shipping_label
      FROM orders
      WHERE reference = ? AND type = 'catalog_order'
    `).get(orderReference);
    const storedPhone = order ? normalizePhoneNumber(order.phone) : '';
    if (!order || storedPhone !== phone) {
      return res.status(404).json({
        success: false,
        error: 'لم نعثر على طلب بهذه البيانات. راجع رقم الطلب والهاتف وحاول مرة أخرى.',
      });
    }

    res.set('Cache-Control', 'no-store');
    return res.json({
      success: true,
      order: {
        id: Number(order.id),
        reference: order.reference,
        status: order.fulfillment_status,
        fulfillmentMethod: order.fulfillment_method,
        paymentMethod: order.payment_method,
        paymentStatus: order.payment_status,
        paymentNoticeWhatsAppUrl: order.payment_status === 'unpaid' &&
          order.payment_method === 'wallet_transfer'
          ? makePaymentNoticeWhatsAppUrl(order.reference, order.total_price)
          : null,
        items: JSON.parse(order.items_json).map(({ name, quantity }) => ({ name, quantity })),
        modifications: order.modification_log ? JSON.parse(order.modification_log) : [],
        modificationNote: order.modification_note || '',
        totalPrice: order.total_price,
        createdAt: order.created_at,
        statusUpdatedAt: order.status_updated_at,
        hasShippingLabel: Boolean(order.has_shipping_label),
      },
    });
  } catch (error) {
    console.error('Order lookup failed:', error);
    return res.status(500).json({ success: false, error: 'تعذر البحث عن الطلب الآن.' });
  }
});

app.get('/api/orders/track/:token', (req, res) => {
  const token = req.params.token;
  if (!database) {
    return res.status(503).json({ success: false, error: 'خدمة متابعة الطلبات غير متاحة الآن.' });
  }
  if (!/^[a-f0-9]{64}$/i.test(token)) {
    return res.status(404).json({ success: false, error: 'رابط متابعة الطلب غير صالح.' });
  }

  try {
    const tokenHash = crypto.createHash('sha256').update(token.toLowerCase()).digest('hex');
    const order = database.prepare(`
      SELECT id, reference, fulfillment_status, fulfillment_method, shipping_company,
        payment_method, payment_status, items_json, total_price, created_at, status_updated_at,
        modification_log, modification_note,
        EXISTS (
          SELECT 1 FROM order_labels WHERE order_labels.order_id = orders.id
        ) AS has_shipping_label
      FROM orders
      WHERE type = 'catalog_order' AND tracking_token_hash = ?
    `).get(tokenHash);
    if (!order) {
      return res.status(404).json({ success: false, error: 'الطلب غير موجود أو رابط المتابعة غير صالح.' });
    }

    res.set('Cache-Control', 'no-store');
    res.json({
      success: true,
      order: {
        id: Number(order.id),
        reference: order.reference,
        status: order.fulfillment_status,
        fulfillmentMethod: order.fulfillment_method,
        shippingCompany: order.shipping_company,
        paymentMethod: order.payment_method,
        paymentStatus: order.payment_status,
        paymentNoticeWhatsAppUrl: order.payment_status === 'unpaid' &&
          order.payment_method === 'wallet_transfer'
          ? makePaymentNoticeWhatsAppUrl(order.reference, order.total_price)
          : null,
        items: JSON.parse(order.items_json).map(({ name, quantity }) => ({ name, quantity })),
        modifications: order.modification_log ? JSON.parse(order.modification_log) : [],
        modificationNote: order.modification_note || '',
        totalPrice: order.total_price,
        createdAt: order.created_at,
        statusUpdatedAt: order.status_updated_at,
        hasShippingLabel: Boolean(order.has_shipping_label),
        shippingLabelUrl: order.has_shipping_label
          ? `/api/orders/track/${token.toLowerCase()}/label`
          : null,
      },
    });
  } catch (error) {
    console.error('Order tracking data could not be loaded:', error);
    res.status(500).json({ success: false, error: 'تعذر تحميل حالة الطلب الآن.' });
  }
});

app.get('/api/orders/track/:token/label', (req, res) => {
  const token = req.params.token;
  if (!database) {
    return res.status(503).json({ success: false, error: 'خدمة متابعة الطلبات غير متاحة الآن.' });
  }
  if (!/^[a-f0-9]{64}$/i.test(token)) {
    return res.status(404).json({ success: false, error: 'رابط بوليصة الشحن غير صالح.' });
  }

  try {
    const tokenHash = crypto.createHash('sha256').update(token.toLowerCase()).digest('hex');
    const label = database.prepare(`
      SELECT order_labels.content_type, order_labels.file_name, order_labels.file_data
      FROM order_labels
      JOIN orders ON orders.id = order_labels.order_id
      WHERE orders.type = 'catalog_order' AND orders.tracking_token_hash = ?
    `).get(tokenHash);
    if (!label) {
      return res.status(404).json({ success: false, error: 'لم تُرفع بوليصة الشحن لهذا الطلب بعد.' });
    }

    res.set({
      'Cache-Control': 'private, no-store',
      'Content-Disposition': `inline; filename="shipping-label.${label.content_type.split('/')[1]}"`,
      'Content-Type': label.content_type,
    });
    res.send(Buffer.from(label.file_data));
  } catch (error) {
    console.error('Shipping label could not be loaded:', error);
    res.status(500).json({ success: false, error: 'تعذر تحميل بوليصة الشحن الآن.' });
  }
});

app.get('/api/admin/coupons', requireAdmin, requirePermission('coupons'), (req, res) => {
  if (!database) {
    return res.status(503).json({ success: false, error: 'قاعدة البيانات غير متاحة.' });
  }
  try {
    const coupons = database.prepare(`
      SELECT id, code, discount_type, discount_value, min_subtotal,
        min_product_quantity, product_names_json, active, created_at
      FROM coupons
      ORDER BY id DESC
    `).all().map((coupon) => ({
      ...coupon,
      product_names: JSON.parse(coupon.product_names_json || '[]'),
      product_names_json: undefined,
    }));
    res.set('Cache-Control', 'no-store');
    res.json({ success: true, coupons });
  } catch (error) {
    console.error('Coupons could not be loaded:', error);
    res.status(500).json({ success: false, error: 'تعذر تحميل القسائم.' });
  }
});

app.post('/api/admin/coupons', requireAdmin, requirePermission('coupons'), (req, res) => {
  if (!database) {
    return res.status(503).json({ success: false, error: 'قاعدة البيانات غير متاحة.' });
  }
  const parsed = parseCouponInput(req.body);
  if (parsed.error) return res.status(400).json({ success: false, error: parsed.error });

  try {
    const existing = database.prepare('SELECT id FROM coupons WHERE code = ? COLLATE NOCASE')
      .get(parsed.code);
    if (existing) {
      return res.status(409).json({ success: false, error: 'كود القسيمة مستخدم بالفعل.' });
    }

    const createdAt = new Date().toISOString();
    const result = database.prepare(`
      INSERT INTO coupons (
        code, discount_type, discount_value, min_subtotal,
        min_product_quantity, product_names_json, active, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, 1, ?)
    `).run(
      parsed.code,
      parsed.discountType,
      parsed.discountValue,
      parsed.minSubtotal,
      parsed.minProductQuantity,
      JSON.stringify(parsed.productNames),
      createdAt
    );
    res.status(201).json({
      success: true,
      coupon: {
        id: Number(result.lastInsertRowid),
        code: parsed.code,
        discount_type: parsed.discountType,
        discount_value: parsed.discountValue,
        min_subtotal: parsed.minSubtotal,
        min_product_quantity: parsed.minProductQuantity,
        product_names: parsed.productNames,
        active: 1,
        created_at: createdAt,
      },
    });
  } catch (error) {
    if (error.message && error.message.includes('UNIQUE constraint failed: coupons.code')) {
      return res.status(409).json({ success: false, error: 'كود القسيمة مستخدم بالفعل.' });
    }
    console.error('Coupon could not be created:', error);
    res.status(500).json({ success: false, error: 'تعذر إنشاء القسيمة.' });
  }
});

app.put('/api/admin/coupons/:id', requireAdmin, requirePermission('coupons'), (req, res) => {
  if (!database) {
    return res.status(503).json({ success: false, error: 'قاعدة البيانات غير متاحة.' });
  }
  const couponId = Number(req.params.id);
  if (!Number.isSafeInteger(couponId) || couponId < 1) {
    return res.status(400).json({ success: false, error: 'رقم القسيمة غير صالح.' });
  }
  const parsed = parseCouponInput(req.body);
  if (parsed.error) return res.status(400).json({ success: false, error: parsed.error });

  try {
    const duplicate = database.prepare(`
      SELECT id FROM coupons WHERE code = ? COLLATE NOCASE AND id != ?
    `).get(parsed.code, couponId);
    if (duplicate) {
      return res.status(409).json({ success: false, error: 'كود القسيمة مستخدم بالفعل.' });
    }

    const result = database.prepare(`
      UPDATE coupons
      SET code = ?, discount_type = ?, discount_value = ?, min_subtotal = ?,
        min_product_quantity = ?, product_names_json = ?
      WHERE id = ?
    `).run(
      parsed.code,
      parsed.discountType,
      parsed.discountValue,
      parsed.minSubtotal,
      parsed.minProductQuantity,
      JSON.stringify(parsed.productNames),
      couponId
    );
    if (result.changes === 0) {
      return res.status(404).json({ success: false, error: 'القسيمة غير موجودة.' });
    }
    res.json({ success: true });
  } catch (error) {
    if (error.message && error.message.includes('UNIQUE constraint failed: coupons.code')) {
      return res.status(409).json({ success: false, error: 'كود القسيمة مستخدم بالفعل.' });
    }
    console.error('Coupon could not be updated:', error);
    res.status(500).json({ success: false, error: 'تعذر تحديث القسيمة.' });
  }
});

app.patch('/api/admin/coupons/:id', requireAdmin, requirePermission('coupons'), (req, res) => {
  if (!database) {
    return res.status(503).json({ success: false, error: 'قاعدة البيانات غير متاحة.' });
  }
  const couponId = Number(req.params.id);
  if (!Number.isSafeInteger(couponId) || couponId < 1 ||
    typeof (req.body && req.body.active) !== 'boolean') {
    return res.status(400).json({ success: false, error: 'رقم القسيمة أو حالتها غير صالحين.' });
  }
  try {
    const result = database.prepare('UPDATE coupons SET active = ? WHERE id = ?')
      .run(req.body.active ? 1 : 0, couponId);
    if (result.changes === 0) {
      return res.status(404).json({ success: false, error: 'القسيمة غير موجودة.' });
    }
    res.json({ success: true });
  } catch (error) {
    console.error('Coupon status could not be updated:', error);
    res.status(500).json({ success: false, error: 'تعذر تحديث حالة القسيمة.' });
  }
});

app.delete('/api/admin/coupons/:id', requireAdmin, requirePermission('coupons'), (req, res) => {
  if (!database) {
    return res.status(503).json({ success: false, error: 'قاعدة البيانات غير متاحة.' });
  }
  const couponId = Number(req.params.id);
  if (!Number.isSafeInteger(couponId) || couponId < 1) {
    return res.status(400).json({ success: false, error: 'رقم القسيمة غير صالح.' });
  }
  try {
    const result = database.prepare('DELETE FROM coupons WHERE id = ?').run(couponId);
    if (result.changes === 0) {
      return res.status(404).json({ success: false, error: 'القسيمة غير موجودة.' });
    }
    res.json({ success: true });
  } catch (error) {
    console.error('Coupon could not be deleted:', error);
    res.status(500).json({ success: false, error: 'تعذر حذف القسيمة.' });
  }
});

app.post(
  '/api/admin/catalog/upload',
  requireAdmin,
  requirePermission('catalog'),
  catalogUpload.single('catalog'),
  async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ success: false, error: 'اختر ملف Excel أولًا.' });
  }
  if (catalogUpdateInProgress) {
    return res.status(409).json({ success: false, error: 'يوجد تحديث آخر للكتالوج. حاول بعد لحظات.' });
  }

  if (process.env.VERCEL && !hasSharedCatalogStorage()) {
    return res.status(503).json({
      success: false,
      error: 'التخزين المشترك غير مربوط. اربط Vercel Blob قبل رفع ملف الكتالوج.',
    });
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  catalogUpdateInProgress = true;

  try {
    const newCatalog = await parseCatalog(req.file.buffer);
    let backupName = 'لا توجد نسخة سابقة';
    const sharedStorage = hasSharedCatalogStorage();

    if (sharedStorage) {
      const previousBuffer = await getSharedCatalogBuffer();
      if (previousBuffer) {
        backupName = `catalog-${stamp}.xlsx`;
        await putBlob(`catalog/backups/${backupName}`, previousBuffer, {
          access: 'private',
          addRandomSuffix: false,
          contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        });
      }
      await putBlob(CATALOG_BLOB_PATH, req.file.buffer, {
        access: 'private',
        addRandomSuffix: false,
        allowOverwrite: true,
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
    } else {
      const backupDirectory = path.join(__dirname, '..', 'pepse-parts-catalog-backups');
      fs.mkdirSync(backupDirectory, { recursive: true });
      const backupPath = path.join(backupDirectory, `catalog-${stamp}.xlsx`);
      const temporaryPath = path.join(__dirname, `.catalog-upload-${process.pid}-${Date.now()}.xlsx`);
      let hasBackup = false;

      try {
        if (fs.existsSync(CATALOG_PATH)) {
          await fs.promises.copyFile(CATALOG_PATH, backupPath);
          backupName = path.basename(backupPath);
          hasBackup = true;
        }
        await fs.promises.writeFile(temporaryPath, req.file.buffer, { flag: 'wx' });
        await fs.promises.copyFile(temporaryPath, CATALOG_PATH);
      } catch (error) {
        if (hasBackup) await fs.promises.copyFile(backupPath, CATALOG_PATH);
        throw error;
      } finally {
        await fs.promises.rm(temporaryPath, { force: true });
      }
    }

    if (database) database.exec('DELETE FROM catalog_overrides');
    const activeCatalog = applyCatalogOverrides(newCatalog);
    catalogByName = activeCatalog.products;
    catalogRowsByName = activeCatalog.productRows;
    catalogImageMap = activeCatalog.images;
    res.json({
      success: true,
      message: sharedStorage
        ? 'تم تحديث الكتالوج المشترك؛ سيظهر التحديث على الموقع المحلي وVercel.'
        : 'تم تحديث كتالوج هذا الجهاز فقط. ليتزامن مع Vercel، اربط هذا الجهاز بتخزين الكتالوج المشترك.',
      productCount: catalogByName.size,
      backupName,
      sharedStorage,
    });
  } catch (error) {
    console.error('Catalog upload failed:', error);
    res.status(400).json({
      success: false,
      error: error.message || 'تعذر التحقق من ملف Excel. لم يتم استبدال الكتالوج.',
    });
  } finally {
    catalogUpdateInProgress = false;
  }
});

app.get('/api/admin/catalog/products', requireAdmin, requirePermission('catalog'), async (req, res) => {
  try {
    await refreshSharedCatalog();
    const products = Array.from(catalogRowsByName.values(), (product) => ({
      name: product.name,
      category: product.category,
      price: product.price,
      stockQuantity: product.stockQuantity,
    })).sort((first, second) => first.name.localeCompare(second.name, 'ar'));
    res.set('Cache-Control', 'no-store');
    res.json({ success: true, products });
  } catch (error) {
    console.error('Admin catalog products could not be loaded:', error);
    res.status(500).json({ success: false, error: 'تعذر تحميل أصناف الكتالوج.' });
  }
});

app.patch('/api/admin/catalog/product', requireAdmin, requirePermission('catalog'), async (req, res) => {
  if (!database) {
    return res.status(503).json({ success: false, error: 'قاعدة البيانات غير متاحة.' });
  }
  if (catalogUpdateInProgress) {
    return res.status(409).json({ success: false, error: 'يوجد تحديث آخر للكتالوج. حاول بعد لحظات.' });
  }

  const body = req.body || {};
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const price = Number(body.price);
  const stockQuantity = Number(body.stockQuantity);
  if (!isNonEmptyString(name, 200) ||
    !Number.isFinite(price) || price <= 0 ||
    !Number.isSafeInteger(stockQuantity) || stockQuantity < 0 || stockQuantity > 1000000) {
    return res.status(400).json({ success: false, error: 'اسم الصنف أو السعر أو الكمية غير صالح.' });
  }

  catalogUpdateInProgress = true;
  try {
    await refreshSharedCatalog();
    const product = catalogRowsByName.get(name);
    if (!product) {
      return res.status(404).json({ success: false, error: 'الصنف غير موجود في ملف الكتالوج.' });
    }

    const reserved = getReservedCatalogQuantities().get(name) || 0;
    if (stockQuantity < reserved) {
      return res.status(409).json({
        success: false,
        error: `لا يمكن ضبط المخزون على أقل من ${reserved}؛ توجد كمية محجوزة في طلبات قائمة.`,
      });
    }

    const updatedProduct = { ...product, price, stockQuantity };
    database.prepare(`
      INSERT INTO catalog_overrides (product_name, price, stock_quantity, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(product_name) DO UPDATE SET
        price = excluded.price,
        stock_quantity = excluded.stock_quantity,
        updated_at = excluded.updated_at
    `).run(name, price, stockQuantity, new Date().toISOString());
    catalogRowsByName.set(name, updatedProduct);
    if (stockQuantity > 0) {
      catalogByName.set(name, {
        name,
        category: product.category,
        price,
        stockQuantity,
        maxQuantity: null,
      });
    } else {
      catalogByName.delete(name);
    }
    catalogImageMap = buildCatalogImageMap(catalogByName);
    res.json({
      success: true,
      product: { name, price, stockQuantity },
    });
  } catch (error) {
    console.error('Catalog product could not be updated:', error);
    res.status(500).json({ success: false, error: 'تعذر حفظ تعديل الصنف.' });
  } finally {
    catalogUpdateInProgress = false;
  }
});

app.post(
  '/api/admin/orders/:id/label',
  requireAdmin,
  requirePermission('order_updates'),
  orderLabelUpload.single('label'),
  (req, res) => {
    if (!database) {
      return res.status(503).json({ success: false, error: 'قاعدة بيانات الطلبات غير متاحة.' });
    }
    const orderId = Number(req.params.id);
    if (!Number.isSafeInteger(orderId) || orderId < 1 || !req.file) {
      return res.status(400).json({ success: false, error: 'رقم الطلب أو صورة البوليصة غير صالحين.' });
    }

    const bytes = req.file.buffer;
    const validImage = req.file.mimetype === 'image/jpeg'
      ? bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
      : req.file.mimetype === 'image/png'
        ? bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
        : req.file.mimetype === 'image/webp'
          ? bytes.length >= 12 &&
            bytes.toString('ascii', 0, 4) === 'RIFF' &&
            bytes.toString('ascii', 8, 12) === 'WEBP'
          : bytes.length >= 12 &&
            bytes.toString('ascii', 4, 8) === 'ftyp' &&
            ['heic', 'heif', 'heix', 'mif1', 'msf1'].includes(bytes.toString('ascii', 8, 12));
    if (!validImage) {
      return res.status(400).json({ success: false, error: 'محتوى الصورة لا يطابق صيغة الملف.' });
    }

    try {
      const order = database.prepare(`
        SELECT type, fulfillment_method, fulfillment_status FROM orders WHERE id = ?
      `).get(orderId);
      if (!order) return res.status(404).json({ success: false, error: 'الطلب غير موجود.' });
      if (order.type !== 'catalog_order' || order.fulfillment_method !== 'shipping') {
        return res.status(400).json({ success: false, error: 'رفع بوليصة الشحن متاح لطلبات الشحن فقط.' });
      }
      if (order.fulfillment_status === 'cancelled') {
        return res.status(409).json({ success: false, error: 'لا يمكن رفع بوليصة لطلب ملغي.' });
      }

      database.prepare(`
        INSERT INTO order_labels (order_id, content_type, file_name, file_data, created_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(order_id) DO UPDATE SET
          content_type = excluded.content_type,
          file_name = excluded.file_name,
          file_data = excluded.file_data,
          created_at = excluded.created_at
      `).run(
        orderId,
        req.file.mimetype,
        path.basename(req.file.originalname).slice(0, 160),
        bytes,
        new Date().toISOString()
      );
      res.json({ success: true });
    } catch (error) {
      console.error('Shipping label could not be saved:', error);
      res.status(500).json({ success: false, error: 'تعذر حفظ بوليصة الشحن.' });
    }
  }
);

app.get('/api/admin/orders/:id/label', requireAdmin, requirePermission('order_updates'), (req, res) => {
  if (!database) {
    return res.status(503).json({ success: false, error: 'قاعدة بيانات الطلبات غير متاحة.' });
  }
  const orderId = Number(req.params.id);
  if (!Number.isSafeInteger(orderId) || orderId < 1) {
    return res.status(400).json({ success: false, error: 'رقم الطلب غير صالح.' });
  }
  try {
    const label = database.prepare(`
      SELECT content_type, file_name, file_data FROM order_labels WHERE order_id = ?
    `).get(orderId);
    if (!label) return res.status(404).json({ success: false, error: 'لا توجد بوليصة مرفوعة لهذا الطلب.' });
    res.set({
      'Cache-Control': 'private, no-store',
      'Content-Disposition': `attachment; filename="order-${orderId}-label.${label.content_type.split('/')[1]}"`,
      'Content-Type': label.content_type,
    });
    res.send(Buffer.from(label.file_data));
  } catch (error) {
    console.error('Admin shipping label could not be loaded:', error);
    res.status(500).json({ success: false, error: 'تعذر تحميل بوليصة الشحن.' });
  }
});

app.patch('/api/admin/orders/:id', requireAdmin, requirePermission('order_updates'), (req, res) => {
  if (!database) {
    return res.status(503).json({ success: false, error: 'قاعدة بيانات الطلبات غير متاحة.' });
  }
  const orderId = Number(req.params.id);
  const body = req.body || {};
  if (!Number.isSafeInteger(orderId) || orderId < 1) {
    return res.status(400).json({ success: false, error: 'رقم الطلب غير صالح.' });
  }
  const updates = [];
  const values = [];
  if (Object.prototype.hasOwnProperty.call(body, 'fulfillmentStatus')) {
    if (!['preparing', 'ready', 'shipped', 'cancelled'].includes(body.fulfillmentStatus)) {
      return res.status(400).json({ success: false, error: 'حالة تجهيز الطلب غير صالحة.' });
    }
    const order = database.prepare(`
      SELECT type, fulfillment_method FROM orders WHERE id = ?
    `).get(orderId);
    if (!order) return res.status(404).json({ success: false, error: 'الطلب غير موجود.' });
    if (order.type !== 'catalog_order' ||
      (body.fulfillmentStatus === 'shipped' && order.fulfillment_method !== 'shipping')) {
      return res.status(400).json({ success: false, error: 'حالة الطلب لا تناسب طريقة الاستلام.' });
    }

    updates.push('fulfillment_status = ?', 'status = ?', 'status_updated_at = ?');
    values.push(
      body.fulfillmentStatus,
      body.fulfillmentStatus === 'cancelled'
        ? 'cancelled'
        : body.fulfillmentStatus === 'shipped'
          ? 'shipped'
          : 'confirmed',
      new Date().toISOString()
    );
  }
  if (Object.prototype.hasOwnProperty.call(body, 'status')) {
    if (!['new', 'confirmed', 'shipped', 'cancelled'].includes(body.status)) {
      return res.status(400).json({ success: false, error: 'حالة الطلب غير صالحة.' });
    }
    updates.push('status = ?');
    values.push(body.status);
  }
  if (Object.prototype.hasOwnProperty.call(body, 'paymentStatus')) {
    if (!['unpaid', 'paid'].includes(body.paymentStatus)) {
      return res.status(400).json({ success: false, error: 'حالة الدفع غير صالحة.' });
    }
    updates.push('payment_status = ?');
    values.push(body.paymentStatus);
  }
  if (Object.prototype.hasOwnProperty.call(body, 'items')) {
    if (!Array.isArray(body.items) || body.items.length === 0 || body.items.length > 100) {
      return res.status(400).json({ success: false, error: 'أصناف الفاتورة المعدلة غير صالحة.' });
    }
    const originalOrder = database.prepare(`
      SELECT type, items_json, coupon_code, discount_amount, total_price,
        modification_log, modification_note
      FROM orders WHERE id = ?
    `).get(orderId);
    if (!originalOrder || originalOrder.type !== 'catalog_order') {
      return res.status(404).json({ success: false, error: 'طلب الكتالوج غير موجود.' });
    }
    const originalItems = JSON.parse(originalOrder.items_json);
    const originalByName = new Map(originalItems.map((item) => [item.name, item]));
    const modifiedItems = [];
    const modifications = [];
    for (const submitted of body.items) {
      if (!submitted || typeof submitted.name !== 'string' || !originalByName.has(submitted.name)) {
        return res.status(400).json({ success: false, error: 'يوجد صنف غير تابع لهذه الفاتورة.' });
      }
      const quantity = Number(submitted.quantity);
      const unitPrice = roundCurrency(Number(submitted.unitPrice));
      if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > MAX_ORDER_QUANTITY ||
        !Number.isFinite(unitPrice) || unitPrice <= 0 || unitPrice > 10000000) {
        return res.status(400).json({
          success: false,
          error: 'ادخل كمية وسعرًا صالحين لكل صنف.',
        });
      }
      modifiedItems.push({ name: submitted.name, quantity, unitPrice });
      const original = originalByName.get(submitted.name);
      if (original.quantity !== quantity || roundCurrency(original.unitPrice) !== unitPrice) {
        modifications.push({
          name: submitted.name,
          previousQuantity: original.quantity,
          quantity,
          previousUnitPrice: roundCurrency(original.unitPrice),
          unitPrice,
        });
      }
    }
    if (modifiedItems.length !== originalItems.length) {
      return res.status(400).json({ success: false, error: 'يجب الحفاظ على جميع أصناف الفاتورة.' });
    }
    const subtotal = roundCurrency(modifiedItems.reduce(
      (total, item) => total + item.unitPrice * item.quantity,
      0
    ));
    let discountAmount = roundCurrency(originalOrder.discount_amount || 0);
    let totalPrice = roundCurrency(subtotal - discountAmount);
    if (originalOrder.coupon_code) {
      const couponResult = getCouponDiscount(originalOrder.coupon_code, subtotal, modifiedItems);
      if (!couponResult.error) {
        discountAmount = couponResult.discountAmount;
        totalPrice = couponResult.totalPrice;
      } else {
        discountAmount = 0;
        totalPrice = subtotal;
        updates.push('coupon_code = ?', 'details = ?');
        values.push(
          null,
          `تم إلغاء القسيمة ${originalOrder.coupon_code} بعد تعديل الفاتورة لعدم استيفاء شروطها.`
        );
      }
    }
    const note = typeof body.modificationNote === 'string'
      ? body.modificationNote.trim().slice(0, 500)
      : '';
    const priorLog = originalOrder.modification_log
      ? JSON.parse(originalOrder.modification_log)
      : [];
    const combinedLog = [
      ...priorLog,
      ...(modifications.length
        ? [{
          at: new Date().toISOString(),
          changes: modifications,
          note,
        }]
        : []),
    ].slice(-20);
    if (modifications.length === 0 && note && !priorLog.length) {
      combinedLog.push({
        at: new Date().toISOString(),
        changes: [],
        note,
      });
    }
    updates.push(
      'items_json = ?',
      'discount_amount = ?',
      'total_price = ?',
      'modification_log = ?',
      'modification_note = ?'
    );
    values.push(
      JSON.stringify(modifiedItems),
      discountAmount,
      totalPrice,
      combinedLog.length ? JSON.stringify(combinedLog) : null,
      note || null
    );
  }
  if (updates.length === 0) {
    return res.status(400).json({ success: false, error: 'رقم الطلب أو الحالة غير صالحين.' });
  }

  try {
    values.push(orderId);
    const result = database.prepare(
      `UPDATE orders SET ${updates.join(', ')} WHERE id = ?`
    ).run(...values);
    if (result.changes === 0) {
      return res.status(404).json({ success: false, error: 'الطلب غير موجود.' });
    }
    if (body.fulfillmentStatus === 'cancelled') {
      database.prepare('DELETE FROM order_labels WHERE order_id = ?').run(orderId);
    }
    res.json({ success: true });
  } catch (error) {
    console.error('Order status could not be updated:', error);
    res.status(500).json({ success: false, error: 'تعذر تحديث حالة الطلب.' });
  }
});

app.use((error, req, res, next) => {
  if (error instanceof multer.MulterError) {
    const message = req.path.includes('/label')
      ? 'الصورة أكبر من الحد المسموح أو غير مقبولة.'
      : 'الملف كبير جدًا أو غير مقبول.';
    return res.status(400).json({ success: false, error: message });
  }
  if (error) {
    if (req.path.startsWith('/api/admin/catalog/upload')) {
      return res.status(400).json({ success: false, error: error.message });
    }
    if (req.path.includes('/label')) {
      return res.status(400).json({ success: false, error: error.message });
    }
  }
  next(error);
});

app.get('/admin', (req, res) => {
  res.sendFile(path.join(__dirname, 'admin.html'));
});

app.get('/lcd-images/:file', (req, res, next) => {
  if (!/^[^/\\]+\.(?:jpe?g|png|webp)$/i.test(req.params.file)) return next();
  const requestedFile = path.basename(req.params.file);
  if (!fs.existsSync(path.join(LCD_IMAGE_DIR, requestedFile))) return next();
  res.set('Cache-Control', 'public, max-age=604800, immutable');
  res.sendFile(path.join(LCD_IMAGE_DIR, requestedFile));
});

const publicFiles = new Set([
  'pag2.html',
  'products.html',
  'cart.html',
  'cart-content.html',
  'track.html',
  'orders.html',
  'admin.html',
  'styles.css',
  'script.js',
  'products.js',
  'admin.js',
  'tracking.js',
  'orders.js',
  'lcd-placeholder.svg',
  'battery-placeholder.svg',
  'instapay-icon.svg',
  'wallet-icon.svg',
  'WhatsApp Image 2026-10-11 at 2.39.20 PM.jpeg',
]);

app.get('*', (req, res, next) => {
  let requestedFile;
  try {
    requestedFile = decodeURIComponent(req.path).replace(/^\/+/, '');
  } catch (error) {
    return next(error);
  }

  if (!publicFiles.has(requestedFile)) return next();
  if (/\.(?:css|js|svg|jpeg|jpg|png|webp|pdf)$/i.test(requestedFile)) {
    res.set('Cache-Control', 'public, max-age=3600');
  } else {
    res.set('Cache-Control', 'no-cache');
  }
  res.sendFile(path.join(__dirname, requestedFile), (error) => {
    if (error) next(error);
  });
});

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'pag2.html'));
});

app.get('*', (req, res) => {
  if (path.extname(req.path)) return res.sendStatus(404);
  res.sendFile(path.join(__dirname, 'pag2.html'));
});

async function startServer() {
  await ensureCatalogReady();
  app.listen(PORT, () => {
    if (!process.env.ADMIN_PASSWORD) {
      console.warn('Set ADMIN_PASSWORD to enable the orders dashboard at /admin.');
    } else if (process.env.ADMIN_PASSWORD.length < 12) {
      console.warn('ADMIN_PASSWORD should be at least 12 characters long.');
    }
    console.log(`PEPSE PARTS server is running on http://localhost:${PORT}`);
  });
}

if (require.main === module) {
  startServer().catch((error) => {
    console.error('The catalog could not be loaded:', error);
    if (database) database.close();
    process.exitCode = 1;
  });
}

module.exports = app;
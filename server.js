const express = require("express");
const path = require("path");
const fs = require("fs/promises");
const crypto = require("crypto");
const os = require("os");
const QRCode = require("qrcode");

const app = express();
const dataDir = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : process.env.VERCEL
    ? path.join(os.tmpdir(), "zomax-marketplace-data")
    : path.join(__dirname, "data");
const supabaseUrl = String(process.env.SUPABASE_URL || "").replace(/\/+$/, "");
const supabaseServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const productMediaBucket = "zomax-product-media";
let dataInitialization;

const files = {
  products: path.join(dataDir, "products.json"),
  cart: path.join(dataDir, "cart.json"),
  wishlist: path.join(dataDir, "wishlist.json"),
  orders: path.join(dataDir, "orders.json"),
  account: path.join(dataDir, "account.json"),
  reviews: path.join(dataDir, "reviews.json"),
  currentUser: path.join(dataDir, "currentUser.json"),
  users: path.join(dataDir, "users.json"),
  sessions: path.join(dataDir, "sessions.json"),
  stores: path.join(dataDir, "stores.json"),
  promotions: path.join(dataDir, "promotions.json"),
  marketingEvents: path.join(dataDir, "marketingEvents.json"),
  leads: path.join(dataDir, "leads.json")
};

const defaultAccount = {
  name: "",
  username: "",
  email: "",
  phone: "",
  address: "",
  paymentMethod: "",
  cardName: "",
  cardLast4: "",
  memberSince: ""
};

async function ensureDataFiles() {
  await fs.mkdir(dataDir, { recursive: true });

  const defaults = {
    products: [],
    cart: [],
    wishlist: [],
    orders: [],
    account: defaultAccount,
    reviews: {},
    currentUser: null,
    users: [],
    sessions: [],
    stores: [],
    promotions: [],
    marketingEvents: [],
    leads: []
  };

  await Promise.all(
    Object.entries(files).map(async ([key, filePath]) => {
      try {
        await fs.access(filePath);
      } catch {
        await fs.writeFile(filePath, JSON.stringify(defaults[key], null, 2), "utf8");
      }
    })
  );
}

function databaseConfigurationError() {
  if (Boolean(supabaseUrl) !== Boolean(supabaseServiceRoleKey)) {
    return "Set both SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.";
  }
  if (process.env.VERCEL && !supabaseUrl) {
    return "Configure Supabase before using the marketplace API.";
  }
  if (supabaseUrl) {
    try {
      const url = new URL(supabaseUrl);
      if (!["http:", "https:"].includes(url.protocol) || url.pathname !== "/") {
        return "SUPABASE_URL must be a valid project URL.";
      }
    } catch {
      return "SUPABASE_URL must be a valid project URL.";
    }
  }
  return "";
}

function hasSupabaseConfig() {
  return Boolean(supabaseUrl && supabaseServiceRoleKey);
}

async function supabaseRequest(url, options = {}) {
  let response;
  try {
    response = await fetch(url, {
      ...options,
      headers: {
        apikey: supabaseServiceRoleKey,
        Authorization: `Bearer ${supabaseServiceRoleKey}`,
        ...options.headers
      }
    });
  } catch (cause) {
    const error = new Error("Unable to reach Supabase.");
    error.statusCode = 502;
    error.cause = cause;
    throw error;
  }
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 300);
    const error = new Error(`Supabase request failed (${response.status}): ${detail}`);
    error.statusCode = 502;
    throw error;
  }
  return response;
}

function requestError(message, statusCode) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function parseProductMedia(dataUrl, kind) {
  const match = /^data:([^;,]+);base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
  const extensions = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "video/mp4": "mp4",
    "video/webm": "webm",
    "video/quicktime": "mov"
  };
  const mimeType = match?.[1];
  const isExpectedKind = kind === "image" ? mimeType?.startsWith("image/") : mimeType?.startsWith("video/");
  if (!match || !extensions[mimeType] || !isExpectedKind) {
    throw requestError(`Product ${kind} must use a supported file format.`, 400);
  }
  const buffer = Buffer.from(match[2], "base64");
  if (!buffer.length || buffer.toString("base64") !== match[2]) {
    throw requestError(`Product ${kind} data is invalid.`, 400);
  }
  return { buffer, extension: extensions[mimeType], mimeType };
}

async function storeProductMedia(ownerId, imageSources, videoSource) {
  if (!hasSupabaseConfig()) return { images: imageSources, video: videoSource };
  if (imageSources.length > 8) throw requestError("Upload up to 8 product photos.", 400);

  const filesToUpload = [
    ...imageSources.map(source => ({ source, kind: "image" })),
    ...(videoSource ? [{ source: videoSource, kind: "video" }] : [])
  ];
  const preparedFiles = filesToUpload.map(file => {
    if (/^https:\/\//i.test(file.source)) return { ...file, url: file.source };
    return { ...file, ...parseProductMedia(file.source, file.kind) };
  });
  const totalSize = preparedFiles.reduce((sum, file) => sum + (file.buffer?.length || 0), 0);
  if (totalSize > 3 * 1024 * 1024) {
    throw requestError("The combined product photos and video must be 3MB or smaller.", 413);
  }

  const publicUrls = [];
  for (const file of preparedFiles) {
    if (file.url) {
      publicUrls.push(file.url);
      continue;
    }
    const objectPath = `${encodeURIComponent(ownerId)}/${crypto.randomUUID()}.${file.extension}`;
    const encodedPath = objectPath.split("/").map(encodeURIComponent).join("/");
    const uploadUrl = new URL(`/storage/v1/object/${productMediaBucket}/${encodedPath}`, supabaseUrl);
    await supabaseRequest(uploadUrl, {
      method: "POST",
      headers: {
        "Content-Type": file.mimeType,
        "x-upsert": "false"
      },
      body: file.buffer
    });
    const publicUrl = new URL(
      `/storage/v1/object/public/${productMediaBucket}/${encodedPath}`,
      supabaseUrl
    );
    publicUrls.push(publicUrl.toString());
  }

  return {
    images: publicUrls.slice(0, imageSources.length),
    video: videoSource ? publicUrls[publicUrls.length - 1] : ""
  };
}

function initializeDataFiles() {
  if (hasSupabaseConfig() || process.env.VERCEL || databaseConfigurationError()) return Promise.resolve();
  if (!dataInitialization) dataInitialization = ensureDataFiles();
  return dataInitialization;
}

function publicUser(user) {
  return {
    id: user.id,
    username: user.username,
    name: user.name,
    email: user.email,
    role: user.role,
    memberSince: user.memberSince
  };
}

function requestToken(req) {
  const authorization = req.get("authorization") || "";
  return authorization.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
}

function hashSessionToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

async function createSession(userId) {
  const token = crypto.randomBytes(32).toString("hex");
  const sessions = await readJson(files.sessions, []);
  const now = Date.now();
  const activeSessions = sessions.filter(session => session.expiresAt > now);
  activeSessions.push({ tokenHash: hashSessionToken(token), userId, expiresAt: now + 30 * 24 * 60 * 60 * 1000 });
  await writeJson(files.sessions, activeSessions);
  return token;
}

async function findSessionUser(req) {
  const token = requestToken(req);
  if (!token) return null;
  const sessions = await readJson(files.sessions, []);
  const tokenHash = hashSessionToken(token);
  const session = sessions.find(item => item.tokenHash === tokenHash && item.expiresAt > Date.now());
  if (!session) return null;
  const users = await readJson(files.users, []);
  return users.find(user => user.id === session.userId) || null;
}

async function authenticatedUser(req, res) {
  const user = await findSessionUser(req);
  if (!user) {
    res.status(401).json({ error: "Sign in to continue." });
    return null;
  }
  return user;
}

function makeStoreSlug(value) {
  return String(value || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48);
}

function publicStore(store) {
  const { ownerId, storeName, storeSlug, storeDescription, storeLogo, storeEmail, storePhone, storeLocation, storeHours, shippingInfo, deliveryAreas, deliveryEstimate, whatsappPhone, returnPolicy, businessType } = store;
  return { storeName, storeSlug, storeDescription, storeLogo, storeEmail, storePhone, storeLocation, storeHours, shippingInfo, deliveryAreas, deliveryEstimate, whatsappPhone, returnPolicy, businessType };
}

function passwordHash(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString("hex");
}

function passwordsMatch(password, salt, expectedHash) {
  const actual = Buffer.from(passwordHash(password, salt), "hex");
  const expected = Buffer.from(expectedHash, "hex");
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

async function readDataValue(key, fallback, filePath) {
  if (hasSupabaseConfig()) {
    const url = new URL("/rest/v1/zomax_data", supabaseUrl);
    url.searchParams.set("key", `eq.${key}`);
    url.searchParams.set("select", "value");
    const response = await supabaseRequest(url);
    const rows = await response.json();
    return rows.length ? rows[0].value : fallback;
  }
  try {
    const raw = await fs.readFile(filePath, "utf8");
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

async function writeDataValue(key, data, filePath) {
  if (hasSupabaseConfig()) {
    const url = new URL("/rest/v1/zomax_data", supabaseUrl);
    url.searchParams.set("on_conflict", "key");
    await supabaseRequest(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Prefer: "resolution=merge-duplicates,return=minimal"
      },
      body: JSON.stringify([{ key, value: data }])
    });
    return;
  }
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(data, null, 2), "utf8");
}

async function readJson(filePath, fallback) {
  return readDataValue(path.basename(filePath, ".json"), fallback, filePath);
}

async function writeJson(filePath, data) {
  return writeDataValue(path.basename(filePath, ".json"), data, filePath);
}

function userDataFile(collection, userId) {
  const userHash = crypto.createHash("sha256").update(userId).digest("hex");
  return path.join(dataDir, `${collection}-${userHash}.json`);
}

async function readUserData(collection, userId, fallback) {
  return readDataValue(`${collection}:${userId}`, fallback, userDataFile(collection, userId));
}

async function writeUserData(collection, userId, data) {
  return writeDataValue(`${collection}:${userId}`, data, userDataFile(collection, userId));
}

app.disable("x-powered-by");
app.use(express.json({ limit: "5mb" }));
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname)));
app.use((req, res, next) => {
  const configurationError = databaseConfigurationError();
  if ((req.path === "/health" || req.path.startsWith("/api/")) && configurationError) {
    return res.status(503).json({ ok: false, error: configurationError });
  }
  initializeDataFiles().then(() => next(), next);
});

app.get("/health", (req, res) => {
  res.json({
    ok: true,
    environment: process.env.NODE_ENV || "development",
    time: new Date().toISOString()
  });
});

app.get("/api/qr", async (req, res) => {
  const text = String(req.query.text || "");
  if (!text || text.length > 2048) return res.status(400).json({ error: "Provide a share link up to 2048 characters." });
  let url;
  try {
    url = new URL(text);
  } catch {
    return res.status(400).json({ error: "The QR code link must be a valid URL." });
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return res.status(400).json({ error: "The QR code link must use HTTP or HTTPS." });
  }
  try {
    const svg = await QRCode.toString(url.toString(), {
      type: "svg",
      width: 160,
      margin: 1,
      color: { dark: "#173b31", light: "#ffffff" }
    });
    res.type("image/svg+xml").send(svg);
  } catch (error) {
    console.error("Unable to generate share QR code:", error);
    res.status(500).json({ error: "Unable to generate the QR code." });
  }
});

app.get("/api/stores/me", async (req, res) => {
  const user = await authenticatedUser(req, res);
  if (!user) return;
  const stores = await readJson(files.stores, []);
  res.json(stores.find(store => store.ownerId === user.id) || null);
});

app.post("/api/stores/me", async (req, res) => {
  const user = await authenticatedUser(req, res);
  if (!user) return;
  const body = req.body || {};
  const storeName = String(body.storeName || "").trim();
  const storeSlug = makeStoreSlug(body.storeSlug || storeName);
  if (storeName.length < 2 || storeName.length > 100 || !storeSlug) {
    return res.status(400).json({ error: "Enter a valid store name." });
  }

  const stores = await readJson(files.stores, []);
  if (stores.some(store => store.storeSlug === storeSlug && store.ownerId !== user.id)) {
    return res.status(409).json({ error: "That store link is already in use." });
  }
  const existingIndex = stores.findIndex(store => store.ownerId === user.id);
  const existingStore = existingIndex >= 0 ? stores[existingIndex] : {};
  const store = {
    ...existingStore,
    ownerId: user.id,
    storeName,
    storeSlug,
    storeDescription: String(body.storeDescription || "").trim().slice(0, 1200),
    storeLogo: String(body.storeLogo || "").trim().slice(0, 500),
    storeEmail: String(body.storeEmail || user.email || "").trim().slice(0, 254),
    storePhone: String(body.storePhone || "").trim().slice(0, 40),
    storeLocation: String(body.storeLocation || "").trim().slice(0, 160),
    storeHours: String(body.storeHours || "").trim().slice(0, 120),
    shippingInfo: String(body.shippingInfo || "").trim().slice(0, 300),
    deliveryAreas: String(body.deliveryAreas || "").trim().slice(0, 300),
    deliveryEstimate: String(body.deliveryEstimate || "").trim().slice(0, 120),
    whatsappPhone: String(body.whatsappPhone || "").replace(/[^\d+]/g, "").slice(0, 20),
    returnPolicy: String(body.returnPolicy || "").trim().slice(0, 300),
    businessType: String(body.businessType || "Individual").slice(0, 40),
    updatedAt: new Date().toISOString()
  };
  if (existingIndex >= 0) stores[existingIndex] = store;
  else {
    store.createdAt = store.updatedAt;
    stores.push(store);
  }
  await writeJson(files.stores, stores);
  res.json(publicStore(store));
});

app.get("/api/stores/:slug", async (req, res) => {
  const stores = await readJson(files.stores, []);
  const store = stores.find(item => item.storeSlug === makeStoreSlug(req.params.slug));
  if (!store) return res.status(404).json({ error: "Store not found." });
  const products = await readJson(files.products, []);
  const promotions = (await readJson(files.promotions, [])).filter(item =>
    item.storeSlug === store.storeSlug &&
    item.active &&
    Date.parse(item.startsAt) <= Date.now() &&
    (!item.endsAt || Date.parse(item.endsAt) >= Date.now()) &&
    (!item.maxUses || item.uses < item.maxUses)
  ).map(({ code, type, value, endsAt }) => ({ code, type, value, endsAt }));
  res.json({
    store: publicStore(store),
    products: products.filter(product => product.ownerId === store.ownerId || product.storeSlug === store.storeSlug),
    promotions
  });
});

app.get("/api/products", async (req, res) => {
  const products = await readJson(files.products, []);
  res.json(products);
});

app.post("/api/products", async (req, res) => {
  const user = await authenticatedUser(req, res);
  if (!user) return;
  const body = req.body || {};
  const { name, category, price, image, description, seller, location, stock } = body;
  if (!name || !category || !price) {
    return res.status(400).json({ error: "Missing required product fields" });
  }

  const stores = await readJson(files.stores, []);
  const store = stores.find(item => item.ownerId === user.id);
  if (!store) return res.status(400).json({ error: "Create your store profile before publishing products." });
  if ((image !== undefined && image !== null && typeof image !== "string") ||
      (body.images !== undefined && !Array.isArray(body.images)) ||
      (Array.isArray(body.images) && body.images.some(item => typeof item !== "string")) ||
      (body.video !== undefined && typeof body.video !== "string")) {
    return res.status(400).json({ error: "Product photos and video must be valid uploads." });
  }
  const submittedImages = Array.isArray(body.images)
    ? body.images
    : [image].filter(Boolean);
  if (submittedImages.length > 8) return res.status(400).json({ error: "Upload up to 8 product photos." });
  const coverImage = image || submittedImages.shift();
  if (image && submittedImages[0] === image) submittedImages.shift();
  const imageSources = [...new Set([coverImage, ...submittedImages].filter(Boolean))];
  if (imageSources.length > 8) return res.status(400).json({ error: "Upload up to 8 product photos." });
  const videoSource = typeof body.video === "string" ? body.video : "";
  const numericPrice = Number(price);
  const wholesalePrice = Number(body.wholesalePrice || price);
  const minimumOrder = Number(body.minimumOrder || 1);
  const stockQuantity = Number(stock || 1);
  if (!Number.isFinite(numericPrice) || numericPrice <= 0 || !Number.isFinite(wholesalePrice) || wholesalePrice <= 0 || wholesalePrice > numericPrice ||
      !Number.isInteger(minimumOrder) || minimumOrder < 1 || !Number.isInteger(stockQuantity) || stockQuantity < minimumOrder) {
    return res.status(400).json({ error: "Enter valid prices, minimum order quantity, and stock." });
  }
  const inputTiers = body.priceTiers === undefined ? [] : body.priceTiers;
  if (!Array.isArray(inputTiers)) return res.status(400).json({ error: "Quantity price breaks must be a list." });
  if (inputTiers.some(tier => !tier || typeof tier !== "object" || Array.isArray(tier))) {
    return res.status(400).json({ error: "Each quantity price break must have a quantity and a unit price." });
  }
  const priceTiers = inputTiers.map(tier => ({
    minQuantity: Number(tier.minQuantity),
    unitPrice: Number(tier.unitPrice)
  }));
  priceTiers.sort((a, b) => a.minQuantity - b.minQuantity);
  if (priceTiers.some((tier, index) =>
    !Number.isInteger(tier.minQuantity) ||
    tier.minQuantity <= minimumOrder ||
    tier.minQuantity > stockQuantity ||
    !Number.isFinite(tier.unitPrice) ||
    tier.unitPrice <= 0 ||
    tier.unitPrice >= wholesalePrice ||
    (index > 0 && (tier.minQuantity <= priceTiers[index - 1].minQuantity || tier.unitPrice >= priceTiers[index - 1].unitPrice))
  )) {
    return res.status(400).json({ error: "Quantity price breaks must increase in quantity and decrease in price." });
  }

  const storedMedia = await storeProductMedia(user.id, imageSources, videoSource);
  const products = await readJson(files.products, []);
  const newProduct = {
    id: Date.now(),
    ownerId: user.id,
    storeSlug: store.storeSlug,
    name,
    category,
    price: numericPrice,
    wholesalePrice,
    minimumOrder,
    priceTiers,
    leadTime: String(body.leadTime || store.deliveryEstimate || "Ships in 2-5 days").slice(0, 120),
    deliveryAreas: String(body.deliveryAreas || store.deliveryAreas || "").slice(0, 300),
    deliveryEstimate: String(body.deliveryEstimate || store.deliveryEstimate || "").slice(0, 120),
    shipsInternationally: Boolean(body.shipsInternationally),
    oldPrice: body.oldPrice ? Number(body.oldPrice) : null,
    rating: Number(body.rating || 5),
    reviews: Number(body.reviews || 0),
    seller: seller || "Marketplace seller",
    location: location || "Unknown",
    image: storedMedia.images[0] || "https://images.unsplash.com/photo-1523275335684-37898b6baf30?auto=format&fit=crop&w=900&q=85",
    images: storedMedia.images.slice(1),
    video: storedMedia.video,
    description: description || "Seller-listed product on Zomax.",
    deal: Boolean(body.deal),
    stock: stockQuantity,
    createdAt: new Date().toISOString()
  };

  products.unshift(newProduct);
  await writeJson(files.products, products);
  res.status(201).json(newProduct);
});

app.get("/api/promotions/me", async (req, res) => {
  const user = await authenticatedUser(req, res);
  if (!user) return;
  const promotions = await readJson(files.promotions, []);
  res.json(promotions.filter(promotion => promotion.ownerId === user.id));
});

app.post("/api/promotions", async (req, res) => {
  const user = await authenticatedUser(req, res);
  if (!user) return;
  const body = req.body || {};
  const code = String(body.code || "").trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "").slice(0, 24);
  const type = body.type === "fixed" ? "fixed" : "percent";
  const value = Number(body.value);
  const startsAt = body.startsAt ? new Date(body.startsAt) : new Date();
  const requestedEnd = body.endsAt ? new Date(body.endsAt) : null;
  const maxUses = body.maxUses ? Number(body.maxUses) : null;
  const stores = await readJson(files.stores, []);
  const store = stores.find(item => item.ownerId === user.id);
  if (!store) return res.status(400).json({ error: "Create your store profile before adding a promotion." });
  if (code.length < 3 || !Number.isFinite(value) || value <= 0 || (type === "percent" && value > 90) || (type === "fixed" && value > 100000000)) {
    return res.status(400).json({ error: "Enter a valid promotion code and discount amount." });
  }
  if (!Number.isFinite(startsAt.getTime())) {
    return res.status(400).json({ error: "Enter a valid promotion start date." });
  }
  if (requestedEnd && (!Number.isFinite(requestedEnd.getTime()) || requestedEnd <= startsAt)) {
    return res.status(400).json({ error: "The promotion end date must be after its start date." });
  }
  if (maxUses !== null && (!Number.isInteger(maxUses) || maxUses < 1)) {
    return res.status(400).json({ error: "The usage limit must be a positive whole number." });
  }

  const promotions = await readJson(files.promotions, []);
  if (promotions.some(promotion => promotion.storeSlug === store.storeSlug && promotion.code === code)) {
    return res.status(409).json({ error: "That promotion code already exists for your store." });
  }
  const promotion = {
    id: crypto.randomUUID(),
    ownerId: user.id,
    storeSlug: store.storeSlug,
    code,
    type,
    value,
    startsAt: startsAt.toISOString(),
    endsAt: requestedEnd ? requestedEnd.toISOString() : null,
    maxUses,
    uses: 0,
    active: true,
    createdAt: new Date().toISOString()
  };
  promotions.unshift(promotion);
  await writeJson(files.promotions, promotions);
  res.status(201).json(promotion);
});

app.post("/api/promotions/validate", async (req, res) => {
  const code = String(req.body?.code || "").trim().toUpperCase();
  const storeSlug = makeStoreSlug(req.body?.storeSlug);
  const promotions = await readJson(files.promotions, []);
  const promotion = promotions.find(item => item.storeSlug === storeSlug && item.code === code);
  const now = Date.now();
  if (!promotion || !promotion.active || Date.parse(promotion.startsAt) > now || (promotion.endsAt && Date.parse(promotion.endsAt) < now) || (promotion.maxUses && promotion.uses >= promotion.maxUses)) {
    return res.status(404).json({ error: "That code is not valid for this store." });
  }
  res.json({ code: promotion.code, type: promotion.type, value: promotion.value, storeSlug: promotion.storeSlug });
});

app.patch("/api/promotions/:id", async (req, res) => {
  const user = await authenticatedUser(req, res);
  if (!user) return;
  const promotions = await readJson(files.promotions, []);
  const promotion = promotions.find(item => item.id === req.params.id && item.ownerId === user.id);
  if (!promotion) return res.status(404).json({ error: "Promotion not found." });
  promotion.active = Boolean(req.body?.active);
  await writeJson(files.promotions, promotions);
  res.json(promotion);
});

app.post("/api/promotions/redeem", async (req, res) => {
  const code = String(req.body?.code || "").trim().toUpperCase();
  const storeSlug = makeStoreSlug(req.body?.storeSlug);
  const promotions = await readJson(files.promotions, []);
  const promotion = promotions.find(item => item.storeSlug === storeSlug && item.code === code);
  const now = Date.now();
  if (!promotion || !promotion.active || Date.parse(promotion.startsAt) > now || (promotion.endsAt && Date.parse(promotion.endsAt) < now) || (promotion.maxUses && promotion.uses >= promotion.maxUses)) {
    return res.status(409).json({ error: "That promotion is no longer available. Review your cart and try another code." });
  }
  promotion.uses += 1;
  await writeJson(files.promotions, promotions);
  res.json({ redeemed: true });
});

app.post("/api/marketing/events", async (req, res) => {
  const body = req.body || {};
  const allowedEvents = new Set(["store_view", "product_view", "share", "quote_request", "add_to_cart", "order"]);
  const event = String(body.event || "");
  const storeSlug = makeStoreSlug(body.storeSlug);
  if (!allowedEvents.has(event) || !storeSlug) return res.status(400).json({ error: "Invalid marketing event." });
  const events = await readJson(files.marketingEvents, []);
  events.push({
    event,
    storeSlug,
    productId: String(body.productId || "").slice(0, 80),
    source: String(body.source || "direct").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40) || "direct",
    campaign: String(body.campaign || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64),
    createdAt: new Date().toISOString()
  });
  if (events.length > 25000) events.splice(0, events.length - 25000);
  await writeJson(files.marketingEvents, events);
  res.status(202).json({ accepted: true });
});

app.get("/api/marketing/me", async (req, res) => {
  const user = await authenticatedUser(req, res);
  if (!user) return;
  const stores = await readJson(files.stores, []);
  const store = stores.find(item => item.ownerId === user.id);
  if (!store) return res.json({ events: [], sources: [] });
  const events = (await readJson(files.marketingEvents, [])).filter(item => item.storeSlug === store.storeSlug);
  const bySource = new Map();
  const byCampaign = new Map();
  for (const event of events) {
    const source = event.source || "direct";
    bySource.set(source, (bySource.get(source) || 0) + 1);
    if (event.campaign) byCampaign.set(event.campaign, (byCampaign.get(event.campaign) || 0) + 1);
  }
  res.json({
    events: events.reduce((summary, item) => {
      summary[item.event] = (summary[item.event] || 0) + 1;
      return summary;
    }, {}),
    sources: Array.from(bySource, ([source, visits]) => ({ source, visits })).sort((a, b) => b.visits - a.visits),
    campaigns: Array.from(byCampaign, ([campaign, visits]) => ({ campaign, visits })).sort((a, b) => b.visits - a.visits)
  });
});

app.post("/api/leads", async (req, res) => {
  const body = req.body || {};
  const storeSlug = makeStoreSlug(body.storeSlug);
  const stores = await readJson(files.stores, []);
  const store = stores.find(item => item.storeSlug === storeSlug);
  const products = await readJson(files.products, []);
  const product = products.find(item => String(item.id) === String(body.productId) && (item.ownerId === store?.ownerId || item.storeSlug === storeSlug));
  const name = String(body.name || "").trim();
  const contact = String(body.contact || "").trim();
  const quantity = Number(body.quantity);
  if (!store || !product || name.length < 2 || !contact || !Number.isInteger(quantity) || quantity < Number(product.minimumOrder || 1)) {
    return res.status(400).json({ error: "Complete the quote request with valid product and contact details." });
  }
  const leads = await readJson(files.leads, []);
  const lead = {
    id: crypto.randomUUID(),
    ownerId: store.ownerId,
    storeSlug,
    productId: product.id,
    name: name.slice(0, 100),
    contact: contact.slice(0, 254),
    quantity,
    country: String(body.country || "Nigeria").trim().slice(0, 80),
    message: String(body.message || "").trim().slice(0, 1500),
    marketingOptIn: body.marketingOptIn === true,
    status: "pending",
    createdAt: new Date().toISOString()
  };
  leads.unshift(lead);
  await writeJson(files.leads, leads);
  res.status(201).json(lead);
});

app.get("/api/leads/me", async (req, res) => {
  const user = await authenticatedUser(req, res);
  if (!user) return;
  const leads = await readJson(files.leads, []);
  res.json(leads.filter(lead => lead.ownerId === user.id));
});

app.patch("/api/leads/:id", async (req, res) => {
  const user = await authenticatedUser(req, res);
  if (!user) return;
  const leads = await readJson(files.leads, []);
  const lead = leads.find(item => item.id === req.params.id && item.ownerId === user.id);
  if (!lead) return res.status(404).json({ error: "Lead not found." });
  const allowedStatuses = new Set(["pending", "contacted", "quoted", "accepted", "declined"]);
  if (req.body?.status && !allowedStatuses.has(req.body.status)) {
    return res.status(400).json({ error: "Invalid lead status." });
  }
  if (req.body?.status) lead.status = req.body.status;
  if (typeof req.body?.notes === "string") lead.notes = req.body.notes.trim().slice(0, 1000);
  if (typeof req.body?.followUpAt === "string") lead.followUpAt = req.body.followUpAt.slice(0, 40);
  await writeJson(files.leads, leads);
  res.json(lead);
});

app.get("/api/products/:id/reviews", async (req, res) => {
  const reviews = await readJson(files.reviews, {});
  res.json(reviews[req.params.id] || []);
});

app.post("/api/products/:id/reviews", async (req, res) => {
  const reviews = await readJson(files.reviews, {});
  const productId = String(req.params.id);
  reviews[productId] = reviews[productId] || [];
  const review = {
    author: req.body.author || "Anonymous",
    rating: Number(req.body.rating || 5),
    text: req.body.text || "",
    createdAt: Date.now()
  };
  reviews[productId].push(review);
  await writeJson(files.reviews, reviews);
  res.status(201).json(review);
});

app.delete("/api/products/:id/reviews/:index", async (req, res) => {
  const reviews = await readJson(files.reviews, {});
  const productId = String(req.params.id);
  const index = Number(req.params.index);
  if (!Array.isArray(reviews[productId]) || index < 0 || index >= reviews[productId].length) {
    return res.status(404).json({ error: "Review not found" });
  }
  const [deleted] = reviews[productId].splice(index, 1);
  await writeJson(files.reviews, reviews);
  res.json(deleted || {});
});

app.post("/api/reviews", async (req, res) => {
  const reviews = await readJson(files.reviews, {});
  await writeJson(files.reviews, req.body || reviews);
  res.json(req.body || reviews);
});

app.get("/api/cart", async (req, res) => {
  const user = await authenticatedUser(req, res);
  if (!user) return;
  const cart = await readUserData("cart", user.id, []);
  res.json(cart);
});

app.post("/api/cart", async (req, res) => {
  const user = await authenticatedUser(req, res);
  if (!user) return;
  if (!Array.isArray(req.body)) return res.status(400).json({ error: "Cart must be a list." });
  const cart = req.body;
  await writeUserData("cart", user.id, cart);
  res.json(cart);
});

app.get("/api/wishlist", async (req, res) => {
  const user = await authenticatedUser(req, res);
  if (!user) return;
  const wishlist = await readUserData("wishlist", user.id, []);
  res.json(wishlist);
});

app.post("/api/wishlist", async (req, res) => {
  const user = await authenticatedUser(req, res);
  if (!user) return;
  if (!Array.isArray(req.body)) return res.status(400).json({ error: "Wishlist must be a list." });
  const wishlist = req.body;
  await writeUserData("wishlist", user.id, wishlist);
  res.json(wishlist);
});

app.get("/api/orders", async (req, res) => {
  const user = await authenticatedUser(req, res);
  if (!user) return;
  const orders = await readUserData("orders", user.id, []);
  res.json(orders);
});

app.post("/api/orders", async (req, res) => {
  const user = await authenticatedUser(req, res);
  if (!user) return;
  if (!Array.isArray(req.body)) return res.status(400).json({ error: "Orders must be a list." });
  const orders = req.body;
  await writeUserData("orders", user.id, orders);
  res.json(orders);
});

app.get("/api/account", async (req, res) => {
  const user = await authenticatedUser(req, res);
  if (!user) return;
  const account = await readUserData("account", user.id, defaultAccount);
  res.json(account);
});

app.post("/api/account", async (req, res) => {
  const user = await authenticatedUser(req, res);
  if (!user) return;
  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
    return res.status(400).json({ error: "Account details must be an object." });
  }
  const account = req.body;
  await writeUserData("account", user.id, account);
  res.json(account);
});

app.get("/api/auth/current-user", async (req, res) => {
  const user = await findSessionUser(req);
  if (!user) return res.status(401).json({ error: "Sign in to continue." });
  res.json(publicUser(user));
});

app.post("/api/auth/register", async (req, res) => {
  const name = String(req.body?.name || "").trim();
  const email = String(req.body?.email || "").trim().toLowerCase();
  const password = String(req.body?.password || "");
  if (name.length < 2 || name.length > 100) return res.status(400).json({ error: "Enter your name (2 to 100 characters)." });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: "Enter a valid email address." });
  if (password.length < 8 || password.length > 128) return res.status(400).json({ error: "Use a password between 8 and 128 characters." });

  const users = await readJson(files.users, []);
  if (users.some(user => user.email === email)) return res.status(409).json({ error: "An account already exists for this email. Sign in instead." });

  const salt = crypto.randomBytes(16).toString("hex");
  const username = email.split("@")[0];
  const user = {
    id: crypto.randomUUID(),
    username,
    name,
    email,
    role: "buyer",
    memberSince: new Date().getFullYear().toString(),
    passwordSalt: salt,
    passwordHash: passwordHash(password, salt),
    createdAt: new Date().toISOString()
  };
  users.push(user);
  await writeJson(files.users, users);
  const token = await createSession(user.id);
  res.status(201).json({ user: publicUser(user), token });
});

app.post("/api/auth/login", async (req, res) => {
  const email = String(req.body?.email || "").trim().toLowerCase();
  const password = String(req.body?.password || "");
  const users = await readJson(files.users, []);
  const user = users.find(item => item.email === email);
  if (!user || !passwordsMatch(password, user.passwordSalt, user.passwordHash)) {
    return res.status(401).json({ error: "Email or password is incorrect." });
  }
  const token = await createSession(user.id);
  res.json({ user: publicUser(user), token });
});

app.post("/api/auth/logout", async (req, res) => {
  const token = requestToken(req);
  if (token) {
    const sessions = await readJson(files.sessions, []);
    const tokenHash = hashSessionToken(token);
    await writeJson(files.sessions, sessions.filter(session => session.tokenHash !== tokenHash));
  }
  res.json({ success: true });
});

app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  console.error(`Request failed for ${req.method} ${req.path}:`, error);
  const statusCode = Number.isInteger(error.statusCode)
    ? error.statusCode
    : Number.isInteger(error.status) ? error.status : 500;
  const message = statusCode === 413
    ? "Request body is too large."
    : statusCode < 500 ? error.message : "The request could not be completed.";
  res.status(statusCode).json({ error: message });
});

const port = Number(process.env.PORT) || 3000;

async function startServer() {
  await initializeDataFiles();
  app.listen(port, () => {
    console.log(`Zomax backend running on http://localhost:${port}`);
  });
}

if (require.main === module && !process.env.VERCEL) {
  startServer().catch((error) => {
    console.error("Failed to start server:", error);
    process.exit(1);
  });
}

module.exports = app;

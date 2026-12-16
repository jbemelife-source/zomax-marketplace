const assert = require("node:assert/strict");
const http = require("node:http");
const { once } = require("node:events");
const test = require("node:test");

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

function close(server) {
  return new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  });
}

async function jsonRequest(baseUrl, route, options = {}) {
  const response = await fetch(new URL(route, baseUrl), {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {})
    }
  });
  return { response, body: await response.json() };
}

test("Supabase-backed sessions, stores, and product media survive an app restart", async t => {
  const records = new Map();
  const objects = new Map();
  const mockSupabase = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);

    if (url.pathname === "/rest/v1/zomax_data" && req.method === "GET") {
      const key = url.searchParams.get("key")?.replace(/^eq\./, "");
      const value = records.get(key);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(value === undefined ? [] : [{ value }]));
      return;
    }
    if (url.pathname === "/rest/v1/zomax_data" && req.method === "POST") {
      for (const row of JSON.parse(body.toString("utf8"))) records.set(row.key, row.value);
      res.writeHead(201, { "Content-Type": "application/json" });
      res.end("[]");
      return;
    }
    if (url.pathname.startsWith("/storage/v1/object/") && req.method === "POST") {
      objects.set(url.pathname, body);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end("{}");
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ message: "Not found" }));
  });

  const supabasePort = await listen(mockSupabase);
  const originalEnv = {
    VERCEL: process.env.VERCEL,
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY
  };
  const modulePath = require.resolve("../server");
  let apiServer;

  t.after(async () => {
    if (apiServer?.listening) await close(apiServer);
    await close(mockSupabase);
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    delete require.cache[modulePath];
  });

  process.env.VERCEL = "1";
  process.env.SUPABASE_URL = `http://127.0.0.1:${supabasePort}`;
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";

  const app = require("../server");
  apiServer = app.listen(0, "127.0.0.1");
  await once(apiServer, "listening");
  const apiUrl = `http://127.0.0.1:${apiServer.address().port}`;

  const { response: registerResponse, body: registration } = await jsonRequest(apiUrl, "/api/auth/register", {
    method: "POST",
    body: JSON.stringify({
      name: "Test Seller",
      email: `seller-${Date.now()}@example.com`,
      password: "a-secure-test-password"
    })
  });
  assert.equal(registerResponse.status, 201);

  const authorization = { Authorization: `Bearer ${registration.token}` };
  const { response: unauthenticatedOrders } = await jsonRequest(apiUrl, "/api/orders");
  assert.equal(unauthenticatedOrders.status, 401);
  const { response: saveOrdersResponse } = await jsonRequest(apiUrl, "/api/orders", {
    method: "POST",
    headers: authorization,
    body: JSON.stringify([{ id: "seller-private-order" }])
  });
  assert.equal(saveOrdersResponse.status, 200);

  const { response: storeResponse } = await jsonRequest(apiUrl, "/api/stores/me", {
    method: "POST",
    headers: authorization,
    body: JSON.stringify({ storeName: "Test Store" })
  });
  assert.equal(storeResponse.status, 200);

  const imageData = `data:image/jpeg;base64,${Buffer.from("test-image-data").toString("base64")}`;
  const { response: productResponse, body: product } = await jsonRequest(apiUrl, "/api/products", {
    method: "POST",
    headers: authorization,
    body: JSON.stringify({
      name: "Test product",
      category: "Accessories",
      price: 1000,
      stock: 5,
      images: [imageData]
    })
  });
  assert.equal(productResponse.status, 201);
  assert.match(product.image, /\/storage\/v1\/object\/public\/zomax-product-media\//);
  assert.deepEqual(product.images, []);
  assert.equal(objects.size, 1);
  assert.equal([...objects.values()][0].toString(), "test-image-data");

  await close(apiServer);
  delete require.cache[modulePath];
  apiServer = require("../server").listen(0, "127.0.0.1");
  await once(apiServer, "listening");
  const restartedApiUrl = `http://127.0.0.1:${apiServer.address().port}`;
  const { response: sessionResponse } = await jsonRequest(restartedApiUrl, "/api/auth/current-user", {
    headers: authorization
  });
  assert.equal(sessionResponse.status, 200);
  const { response: ordersResponse, body: orders } = await jsonRequest(restartedApiUrl, "/api/orders", {
    headers: authorization
  });
  assert.equal(ordersResponse.status, 200);
  assert.deepEqual(orders, [{ id: "seller-private-order" }]);

  const { response: secondRegistrationResponse, body: secondRegistration } = await jsonRequest(restartedApiUrl, "/api/auth/register", {
    method: "POST",
    body: JSON.stringify({
      name: "Another Buyer",
      email: `buyer-${Date.now()}@example.com`,
      password: "another-secure-password"
    })
  });
  assert.equal(secondRegistrationResponse.status, 201);
  const { response: secondOrdersResponse, body: secondOrders } = await jsonRequest(restartedApiUrl, "/api/orders", {
    headers: { Authorization: `Bearer ${secondRegistration.token}` }
  });
  assert.equal(secondOrdersResponse.status, 200);
  assert.deepEqual(secondOrders, []);

  const { response: productsResponse, body: products } = await jsonRequest(restartedApiUrl, "/api/products");
  assert.equal(productsResponse.status, 200);
  assert.equal(products.length, 1);
  assert.equal(products[0].image, product.image);

  await close(apiServer);
  delete require.cache[modulePath];
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  apiServer = require("../server").listen(0, "127.0.0.1");
  await once(apiServer, "listening");
  const unconfiguredApiUrl = `http://127.0.0.1:${apiServer.address().port}`;
  const { response: healthResponse, body: health } = await jsonRequest(unconfiguredApiUrl, "/health");
  assert.equal(healthResponse.status, 503);
  assert.match(health.error, /Configure Supabase/);
  const staticResponse = await fetch(unconfiguredApiUrl);
  assert.equal(staticResponse.status, 200);
});

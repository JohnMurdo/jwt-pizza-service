process.env.TEST_DB_NAME = 'pizza_test';

const request = require('supertest');
const mysql = require('mysql2/promise');
const config = require('../src/config.js');

const testDatabaseName = config.db.connection.database;

let app;
let DB;

// async function createAdminUser() {
//   let user = { password: 'toomanysecrets', roles: [{ role: Role.Admin }] };
//   user.name = randomName();
//   user.email = user.name + '@admin.com';

//   await DB.addUser(user);
//   user.password = 'toomanysecrets';

//   return user;
// }

async function resetDatabase() {
  const { DB: db } = require('../src/database/database.js');
  const dbModel = require('../src/database/dbModel.js');
  DB = db;

  await DB.initialized;

  const connection = await mysql.createConnection({
    host: config.db.connection.host,
    user: config.db.connection.user,
    password: config.db.connection.password,
    connectTimeout: config.db.connection.connectTimeout,
  });

  try {
    await connection.query(`DROP DATABASE IF EXISTS ${testDatabaseName}`);
    await connection.query(`CREATE DATABASE ${testDatabaseName}`);
    await connection.query(`USE ${testDatabaseName}`);

    for (const statement of dbModel.tableCreateStatements) {
      await connection.query(statement);
    }

    await DB.addMenuItem({
      title: 'Crusty',
      description: 'A crunchy, satisfying slice of pizza perfection',
      image: 'pizza3.png',
      price: 0.006,
    });

    await DB.addMenuItem({
      title: 'Veggie',
      description: 'A garden of delight',
      image: 'pizza1.png',
      price: 0.0038,
    });
  } finally {
    await connection.end();
  }
}

const testUser = { name: 'pizza diner', email: 'reg@test.com', password: 'a' };
let testUserAuthToken;

beforeAll(async () => {
  await resetDatabase();
  app = require('../src/service');

  testUser.email = `${Math.random().toString(36).substring(2, 12)}@test.com`;
  const registerRes = await request(app).post('/api/auth').send(testUser);
  testUserAuthToken = registerRes.body.token;
});

test('login', async () => {
  const loginRes = await request(app).put('/api/auth').send(testUser);
  expect(loginRes.status).toBe(200);
  expect(loginRes.body.token).toMatch(/^[a-zA-Z0-9\-_]*\.[a-zA-Z0-9\-_]*\.[a-zA-Z0-9\-_]*$/);

  const user = { ...testUser, roles: [{ role: 'diner' }] };
  delete user.password;
  expect(loginRes.body.user).toMatchObject(user);
});

test('get menu as registered user', async () => {
  const menuRes = await request(app)
    .get('/api/order/menu')
    .set('Authorization', `Bearer ${testUserAuthToken}`);

  expect(menuRes.status).toBe(200);
  expect(Array.isArray(menuRes.body)).toBe(true);
  expect(menuRes.body.some((pizza) => pizza.title && pizza.title.toLowerCase().includes('crusty'))).toBe(true);
});

test('create order uses server-side menu details', async () => {
  const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
    ok: true,
    json: async () => ({ reportUrl: 'https://factory.test/report', jwt: 'factory-token' }),
  });

  try {
    const orderRes = await request(app)
      .post('/api/order')
      .set('Authorization', `Bearer ${testUserAuthToken}`)
      .send({
        franchiseId: 1,
        storeId: 1,
        items: [{ menuId: 1, description: 'Tampered description', price: 0.000001 }],
      });

    expect(orderRes.status).toBe(200);
    expect(orderRes.body.order.items).toEqual([
      { menuId: 1, description: 'A crunchy, satisfying slice of pizza perfection', price: 0.006 },
    ]);

    const ordersRes = await request(app)
      .get('/api/order')
      .set('Authorization', `Bearer ${testUserAuthToken}`);
    expect(ordersRes.body.orders[0].items[0]).toMatchObject(orderRes.body.order.items[0]);

    const factoryOrder = JSON.parse(fetchMock.mock.calls[0][1].body).order;
    expect(factoryOrder.items).toEqual(orderRes.body.order.items);
  } finally {
    fetchMock.mockRestore();
  }
});

test('reject order containing unknown menu item', async () => {
  const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
    ok: true,
    json: async () => ({ reportUrl: 'https://factory.test/report', jwt: 'factory-token' }),
  });

  try {
    const orderRes = await request(app)
      .post('/api/order')
      .set('Authorization', `Bearer ${testUserAuthToken}`)
      .send({ franchiseId: 1, storeId: 1, items: [{ menuId: 999999 }] });

    expect(orderRes.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  } finally {
    fetchMock.mockRestore();
  }
});



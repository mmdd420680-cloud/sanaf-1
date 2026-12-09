import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test, { after, before } from 'node:test';
import cookieParser from 'cookie-parser';
import express from 'express';
import mongoose from 'mongoose';
import { signAuthToken } from '../server/src/middleware/auth.middleware.ts';
import { errorHandler } from '../server/src/middleware/error.middleware.ts';
import {
  BrandModel,
  CategoryModel,
  ProductModel,
} from '../server/src/modules/catalog/catalog.model.ts';
import catalogRoutes from '../server/src/modules/catalog/catalog.routes.ts';
import { InventoryMovementModel } from '../server/src/modules/inventory/inventory.model.ts';
import { SearchSynonymModel } from '../server/src/modules/search/search.model.ts';
import { AuditLogModel } from '../server/src/modules/support/support.model.ts';
import { UserModel } from '../server/src/modules/users/user.model.ts';

const ADMIN_ID = '507f1f77bcf86cd799439061';
const CAT_ID = '607f1f77bcf86cd799439161';

interface MockStoredProduct {
  _id: string;
  name: string;
  slug: string;
  sku: string;
  categoryId: string;
  brandId: string | null;
  subcategoryId: string | null;
  description: string;
  basePrice: number;
  stockOnHand: number;
  reservedStock: number;
  status: string;
  variants: unknown[];
  images: unknown[];
  bilingualKeywords: string[];
  metaKeywords: string[];
  features: string[];
  searchTokens?: string[];
  searchNormalizedText?: string;
  updatedAt: Date;
}

const storedProducts: MockStoredProduct[] = [];
let seq = 1;

function makeQueryWrapper<T>(value: T) {
  const chain = {
    select: () => chain,
    sort: () => chain,
    skip: () => chain,
    limit: () => chain,
    populate: () => chain,
    lean: async () => JSON.parse(JSON.stringify(value)),
    then: (resolve: (val: T) => void, reject?: (err: unknown) => void) =>
      Promise.resolve(value).then(resolve, reject),
  };
  return chain;
}

function wrapProductDoc(item: MockStoredProduct) {
  const mutable = {
    ...item,
    save: async () => {
      const idx = storedProducts.findIndex((p) => p._id === mutable._id);
      const { save: _s, toObject: _t, ...clean } = mutable as Record<string, unknown>;
      if (idx >= 0) storedProducts[idx] = clean as unknown as MockStoredProduct;
      return mutable;
    },
    toObject: () => {
      const { save: _s, toObject: _t, ...clean } = mutable as Record<string, unknown>;
      return clean;
    },
  };
  return mutable;
}

const originalReadyState = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');
const originals = {
  userFindById: UserModel.findById,
  auditCreate: AuditLogModel.create,
  invCreate: InventoryMovementModel.create,
  synFind: SearchSynonymModel.find,
  catFindById: CategoryModel.findById,
  catFind: CategoryModel.find,
  brandFindById: BrandModel.findById,
  brandFind: BrandModel.find,
  prodCreate: ProductModel.create,
  prodFindById: ProductModel.findById,
  prodFind: ProductModel.find,
  prodCount: ProductModel.countDocuments,
};

let server: ReturnType<express.Express['listen']>;
let baseUrl = '';
let adminToken = '';

before(async () => {
  Object.defineProperty(mongoose.connection, 'readyState', {
    configurable: true,
    get: () => 1,
  });

  UserModel.findById = (async (id: string) => {
    if (String(id) === ADMIN_ID) {
      return {
        _id: ADMIN_ID,
        name: 'Catalog Admin',
        email: 'catalog-admin@novara.test',
        role: 'super_admin',
        isActive: true,
        tokenVersion: 0,
        permissions: [],
      };
    }
    return null;
  }) as unknown as typeof UserModel.findById;

  AuditLogModel.create = (async () => ({})) as unknown as typeof AuditLogModel.create;
  InventoryMovementModel.create = (async () => ({})) as unknown as typeof InventoryMovementModel.create;
  SearchSynonymModel.find = (() => makeQueryWrapper([])) as unknown as typeof SearchSynonymModel.find;

  const catDoc = { _id: CAT_ID, name: 'Electronics', nameBn: 'ইলেকট্রনিক্স', slug: 'electronics', isActive: true };
  CategoryModel.findById = ((id: string) =>
    makeQueryWrapper(String(id) === CAT_ID ? catDoc : null)) as unknown as typeof CategoryModel.findById;
  CategoryModel.find = (() => makeQueryWrapper([catDoc])) as unknown as typeof CategoryModel.find;
  BrandModel.findById = (() => makeQueryWrapper(null)) as unknown as typeof BrandModel.findById;
  BrandModel.find = (() => makeQueryWrapper([])) as unknown as typeof BrandModel.find;

  ProductModel.create = (async (payload: Record<string, unknown>) => {
    const id = `707f1f77bcf86cd79943${String(seq++).padStart(4, '0')}`;
    const row: MockStoredProduct = {
      _id: id,
      name: String(payload.name || ''),
      slug: String(payload.slug || ''),
      sku: String(payload.sku || ''),
      categoryId: String(payload.categoryId || CAT_ID),
      brandId: (payload.brandId as string | null) ?? null,
      subcategoryId: (payload.subcategoryId as string | null) ?? null,
      description: String(payload.description || ''),
      basePrice: Number(payload.basePrice || 0),
      stockOnHand: Number(payload.stockOnHand || 0),
      reservedStock: 0,
      status: String(payload.status || 'published'),
      variants: Array.isArray(payload.variants) ? payload.variants : [],
      images: Array.isArray(payload.images) ? payload.images : [],
      bilingualKeywords: Array.isArray(payload.bilingualKeywords)
        ? (payload.bilingualKeywords as string[])
        : [],
      metaKeywords: Array.isArray(payload.metaKeywords) ? (payload.metaKeywords as string[]) : [],
      features: Array.isArray(payload.features) ? (payload.features as string[]) : [],
      searchTokens: Array.isArray(payload.searchTokens) ? (payload.searchTokens as string[]) : [],
      searchNormalizedText: String(payload.searchNormalizedText || ''),
      updatedAt: new Date(),
    };
    storedProducts.push(row);
    return wrapProductDoc(row);
  }) as unknown as typeof ProductModel.create;

  ProductModel.findById = (async (id: string) => {
    const found = storedProducts.find((p) => p._id === String(id));
    return found ? wrapProductDoc(found) : null;
  }) as unknown as typeof ProductModel.findById;

  const matchesClause = (prod: MockStoredProduct, clause: Record<string, unknown>): boolean => {
    if (clause.searchTokens && typeof clause.searchTokens === 'object') {
      const tokens = prod.searchTokens || [];
      if ('$in' in clause.searchTokens) {
        const wanted = (clause.searchTokens as { $in: string[] }).$in;
        if (wanted.some((w) => tokens.includes(w))) return true;
      } else if (clause.searchTokens instanceof RegExp) {
        const rx = clause.searchTokens;
        if (tokens.some((t) => rx.test(t))) return true;
      }
    }
    if (clause.searchNormalizedText instanceof RegExp && clause.searchNormalizedText.test(prod.searchNormalizedText || '')) {
      return true;
    }
    if (clause.name instanceof RegExp && clause.name.test(prod.name)) return true;
    if (clause.sku instanceof RegExp && clause.sku.test(prod.sku)) return true;
    return false;
  };

  ProductModel.find = ((filter?: { $or?: Array<Record<string, unknown>> }) => {
    let rows = [...storedProducts];
    if (filter?.$or) {
      rows = rows.filter((p) => filter.$or!.some((c) => matchesClause(p, c)));
    }
    return makeQueryWrapper(rows);
  }) as unknown as typeof ProductModel.find;

  ProductModel.countDocuments = (async (filter?: { $or?: Array<Record<string, unknown>> }) => {
    if (!filter?.$or) return storedProducts.length;
    return storedProducts.filter((p) => filter.$or!.some((c) => matchesClause(p, c))).length;
  }) as unknown as typeof ProductModel.countDocuments;

  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use('/api/catalog', catalogRoutes);
  app.use(errorHandler);

  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });

  adminToken = signAuthToken(ADMIN_ID, 'super_admin');
});

after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
  if (originalReadyState) {
    Object.defineProperty(mongoose.connection, 'readyState', originalReadyState);
  }
  UserModel.findById = originals.userFindById;
  AuditLogModel.create = originals.auditCreate;
  InventoryMovementModel.create = originals.invCreate;
  SearchSynonymModel.find = originals.synFind;
  CategoryModel.findById = originals.catFindById;
  CategoryModel.find = originals.catFind;
  BrandModel.findById = originals.brandFindById;
  BrandModel.find = originals.brandFind;
  ProductModel.create = originals.prodCreate;
  ProductModel.findById = originals.prodFindById;
  ProductModel.find = originals.prodFind;
  ProductModel.countDocuments = originals.prodCount;
});

test('POST /api/catalog/admin/products accepts single Bengali-only title without nameBn and auto-generates ASCII slug + searchTokens', async () => {
  const res = await fetch(`${baseUrl}/api/catalog/admin/products`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'fetch',
      Cookie: `novara_token=${adminToken}`,
    },
    body: JSON.stringify({
      name: 'স্যামসাং গ্যালাক্সি মোবাইল',
      sku: 'SAM-GAL-BN1',
      categoryId: CAT_ID,
      description: 'অফিশিয়াল ওয়ারেন্টি সহ আধুনিক স্মার্টফোন।',
      basePrice: 35000,
      stockOnHand: 10,
      status: 'published',
    }),
  });
  assert.equal(res.status, 201);
  const body = (await res.json()) as { product: Record<string, unknown> };
  assert.equal(body.product.name, 'স্যামসাং গ্যালাক্সি মোবাইল');
  assert.equal(body.product.slug, 'samsung-galaxy-mobile');
  assert.equal('nameBn' in body.product, false);
  assert.equal('searchTokens' in body.product, false);
  assert.equal('searchNormalizedText' in body.product, false);

  const stored = storedProducts.find((p) => p.sku === 'SAM-GAL-BN1');
  assert.ok(stored?.searchTokens?.includes('samsung'));
  assert.ok(stored?.searchTokens?.includes('mobile'));
});

test('POST /api/catalog/admin/products accepts single English-only title and supports cross-language admin search & PATCH reindexing', async () => {
  const res = await fetch(`${baseUrl}/api/catalog/admin/products`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'fetch',
      Cookie: `novara_token=${adminToken}`,
    },
    body: JSON.stringify({
      name: 'Walton Refrigerator',
      sku: 'WLT-FRG-01',
      categoryId: CAT_ID,
      description: 'Energy efficient frost refrigerator for home.',
      basePrice: 42000,
      stockOnHand: 5,
      status: 'published',
    }),
  });
  assert.equal(res.status, 201);

  const enAdminSearch = await fetch(`${baseUrl}/api/catalog/admin/products?q=samsung`, {
    headers: { Cookie: `novara_token=${adminToken}` },
  });
  assert.equal(enAdminSearch.status, 200);
  const enAdminJson = (await enAdminSearch.json()) as { products: Array<{ sku: string }> };
  assert.ok(enAdminJson.products.some((p) => p.sku === 'SAM-GAL-BN1'));

  const bnAdminSearch = await fetch(`${baseUrl}/api/catalog/admin/products?q=${encodeURIComponent('ফ্রিজ')}`, {
    headers: { Cookie: `novara_token=${adminToken}` },
  });
  assert.equal(bnAdminSearch.status, 200);
  const bnAdminJson = (await bnAdminSearch.json()) as { products: Array<{ sku: string }> };
  assert.ok(bnAdminJson.products.some((p) => p.sku === 'WLT-FRG-01'));

  const samsungDoc = storedProducts.find((p) => p.sku === 'SAM-GAL-BN1')!;
  const patchRes = await fetch(`${baseUrl}/api/catalog/admin/products/${samsungDoc._id}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'fetch',
      Cookie: `novara_token=${adminToken}`,
    },
    body: JSON.stringify({
      name: 'অ্যাপল আইফোন ১৭',
      slug: '',
    }),
  });
  assert.equal(patchRes.status, 200);
  const patchJson = (await patchRes.json()) as { product: Record<string, unknown> };
  assert.equal(patchJson.product.name, 'অ্যাপল আইফোন ১৭');
  assert.ok(String(patchJson.product.slug).includes('apple'));
  const updatedDoc = storedProducts.find((p) => p.sku === 'SAM-GAL-BN1');
  assert.ok(updatedDoc?.searchTokens?.includes('iphone'));
});

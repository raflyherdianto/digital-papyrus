/**
 * API Client for Digital Papyrus Backend
 * Handles all HTTP communication with the Go/Gin REST API.
 */

import {
  captureSession, checkSessionSnapshot, getToken, invalidateSession, redirectToLogin,
  SessionTerminatedError, type SessionSnapshot,
} from './session.ts';

export const API_BASE_URL = import.meta.env?.PUBLIC_API_URL?.trim().replace(/\/+$/, '') || 'https://api.digitalpapyruspublishing.com';

// ─── Types ───────────────────────────────────────────────────────────

export interface Book {
  id: string;
  title: string;
  author: string;
  isbn: string;
  badge: string;
  ggkey: string;
  qrcbn: string;
  price: number;
  rating: number;
  review_count: number;
  description: string;
  image_url: string;
  category_id: string;
  category_name?: string;
  category_slug?: string;
  status: 'draft' | 'published' | 'archived';
  stock: number;
  publisher: string;
  publication_date: string;
  pages: number;
  format: string;
  language: string;
  dimensions: string;
  weight: string;
  created_at: string;
  updated_at: string;
  user_id?: string;
  order_id?: string;
  draft_url?: string;
  validation_status?: 'pending' | 'approved' | 'rejected';
  notes?: string;
  amazon_url?: string;
  gplay_books_url?: string;
  production_cost?: number;
  royalty_fee?: number;
}

export interface Service {
  id: string;
  title: string;
  description: string;
  icon: string;
  tier: 'basic' | 'silver' | 'gold' | 'platinum';
  price: number;
  base_cost?: number;
  price_label: string;
  features: string; // JSON array string
  is_featured: boolean;
  badge: string;
  sort_order: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface CoreService {
  id: string;
  title: string;
  description: string;
  icon: string;
  sort_order: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface User {
  id: string;
  email: string;
  name: string;
  role: 'superadmin' | 'author' | 'customer';
  is_active: boolean;
  phone_number?: string;
  address?: string;
  province?: string;
  city?: string;
  regency?: string;
  district?: string;
  village?: string;
  zip_code?: string;
  created_at: string;
  updated_at: string;
}

export interface Order {
  id: string;
  invoice: string;
  user_id: string;
  user_name: string;
  user_email?: string;
  user_phone?: string;
  user_address?: string;
  items?: OrderItem[];
  notes: string;
  total_qty: number;
  total_weight: number;
  total_price: number;
  payment_type: string;
  status: string;
  shipping_name: string;
  shipping_service: string;
  shipping_price: number;
  actual_shipping_cost?: number;
  tax?: number;
  service_fee?: number;
  discount?: number;
  created_at: string;
  updated_at: string;
}

export interface OrderItem {
  id: string;
  order_id: string;
  service_id?: string;
  book_id?: string;
  item_name: string;
  qty: number;
  total_price: number;
  unit_cogs?: number;
  item_type?: string;
  format?: string;
}

export interface PaginationMeta {
  page: number;
  per_page: number;
  total: number;
  total_pages: number;
}

export interface APIResponse<T> {
  success: boolean;
  message: string;
  data: T;
  meta?: PaginationMeta;
  error?: { code: string; details?: Record<string, string> };
}

export interface LoginResult {
  token: string;
  user: User;
}

export interface BookFilter {
  page?: number;
  per_page?: number;
  status?: string;
  category_id?: string;
  badge?: string;
  search?: string;
  min_price?: number;
  max_price?: number;
  max_rating?: number;
  sort?: 'newest' | 'popular';
}

export interface OrderFilter {
  page?: number;
  per_page?: number;
  status?: string;
  search?: string;
}

export interface CreateOrderPayload {
  invoice?: string;
  user_id?: string;
  customer_name?: string;
  customer_email?: string;
  customer_phone?: string;
  customer_address?: string;
  customer_province?: string;
  customer_city?: string;
  customer_district?: string;
  customer_village?: string;
  customer_zip_code?: string;
  items?: string;
  notes?: string;
  total_qty: number;
  total_weight?: number;
  total_price: number;
  payment_type?: string;
  status?: string;
  shipping_name?: string;
  shipping_service?: string;
  shipping_price?: number;
  tax?: number;
  service_fee?: number;
  discount?: number;
}

// ─── Helper Functions ────────────────────────────────────────────────

/** Format price integer (Rupiah) to display string */
export function formatRupiah(amount: number): string {
  if (amount <= 0) return '--';
  return 'Rp ' + amount.toLocaleString('id-ID');
}

/** Parse features JSON string to array */
export function parseFeatures(features: string): string[] {
  try {
    return JSON.parse(features);
  } catch {
    return [];
  }
}

/** Build URL-safe category slugs (e.g. "Seni & Desain" -> "seni-desain"). */
export function slugifyCategory(value: string): string {
  const slug = value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

  return slug || 'category';
}

function isAcademicDegree(str: string): boolean {
  const s = str.trim().replace(/\.$/, '');
  return /^(?:S\.[A-Za-z.]+|M\.[A-Za-z.]+|Dr\.|Prof\.|Ph\.?D|B\.[A-Za-z.]+|Ir\.|Ns\.|Apt\.|Sp\.[A-Za-z.]*|LL\.?M)$/i.test(s) ||
         /^(?:S\.Pd|M\.Pd|S\.E|M\.M|S\.Kom|M\.Kom|S\.T|M\.T|S\.Si|M\.Si|S\.H|M\.H|S\.Sos|M\.Sos|M\.Sc|B\.Sc|Ph\.D)$/i.test(s);
}

/** Parse combined author string into individual author names, handling academic degrees */
export function parseAuthors(authorStr: string | null | undefined): string[] {
  if (!authorStr || !authorStr.trim()) return [];
  let s = authorStr.trim();
  s = s.replace(/\s*[,–—-]?\s*\bdkk\.?\b/gi, '').trim();

  let rawParts: string[] = [];
  if (s.includes('–') || s.includes(' — ') || /\s+-\s+/.test(s)) {
    const dashParts = s.split(/\s*[–—]\s*|\s+-\s+/).map(p => p.trim()).filter(Boolean);
    dashParts.forEach(dp => {
      const subParts = dp.split(/,\s*/).map(x => x.trim()).filter(Boolean);
      let cur = '';
      for (const sp of subParts) {
        if (!cur) {
          cur = sp;
        } else if (isAcademicDegree(sp)) {
          cur += ', ' + sp;
        } else {
          rawParts.push(cur);
          cur = sp;
        }
      }
      if (cur) rawParts.push(cur);
    });
  } else {
    const commaParts = s.split(/,\s*/).map(p => p.trim()).filter(Boolean);
    let cur = '';
    for (const cp of commaParts) {
      if (!cur) {
        cur = cp;
      } else if (isAcademicDegree(cp)) {
        cur += ', ' + cp;
      } else {
        rawParts.push(cur);
        cur = cp;
      }
    }
    if (cur) rawParts.push(cur);
  }
  return rawParts.map(p => p.trim().replace(/^[,–—-]\s*|\s*[,–—-]$/g, '')).filter(Boolean);
}

/** Format author string: if more than 4 authors, display authors 1-4 followed by 'dkk' */
export function formatAuthors(authorStr: string | null | undefined): string {
  if (!authorStr || !authorStr.trim()) return '-';
  const hadDkk = /\bdkk\.?\b/i.test(authorStr);
  const authors = parseAuthors(authorStr);
  if (authors.length === 0) return authorStr.trim();
  if (authors.length > 4 || hadDkk) {
    return authors.slice(0, 4).join(', ') + ', dkk';
  }
  return authors.join(', ');
}

/** Format all authors: display all parsed author names joined by comma, without 'dkk' */
export function formatAllAuthors(authorStr: string | null | undefined): string {
  if (!authorStr || !authorStr.trim()) return '-';
  const authors = parseAuthors(authorStr);
  if (authors.length === 0) return authorStr.trim();
  return authors.join(', ');
}

// ─── Core Fetch Wrapper ──────────────────────────────────────────────

function apiEndpoint(endpoint: string): string {
  const path = endpoint.split('?')[0];
  if (!path.startsWith('/api/v1/') || /[\\#\x00-\x20\x7f]/.test(path) ||
      /(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i.test(path)) {
    throw new TypeError('Expected an API-relative endpoint starting with /api/v1/.');
  }
  return `${API_BASE_URL}${endpoint}`;
}

function assertCurrentSession(snapshot: SessionSnapshot): void {
  // Recheck the sent session, including expiry while the response or body was pending.
  const status = checkSessionSnapshot(snapshot);
  if (status === 'current') return;
  if (status === 'expired') redirectToLogin();
  throw new SessionTerminatedError();
}

async function fetchSessionResponse(endpoint: string, options: RequestInit): Promise<{
  response: Response;
  sentSession: SessionSnapshot;
}> {
  const url = apiEndpoint(endpoint);
  const headers = new Headers(options.headers);
  const sentSession = captureSession();
  if (!sentSession) {
    redirectToLogin();
    throw new SessionTerminatedError();
  }

  headers.set('Authorization', `Bearer ${sentSession.token}`);
  const response = await fetch(url, { ...options, headers });
  if (response.status === 401) {
    // A 401 can arrive after logout or a second login. Only its own session may be cleared.
    if (invalidateSession(sentSession)) redirectToLogin();
    throw new SessionTerminatedError();
  }

  if (response.ok) assertCurrentSession(sentSession);
  return { response, sentSession };
}

/** Send the current session only to a protected endpoint of the configured API. */
export async function fetchWithSession(endpoint: string, options: RequestInit = {}): Promise<Response> {
  const { response, sentSession } = await fetchSessionResponse(endpoint, options);
  if (response.ok) assertCurrentSession(sentSession);
  return response;
}

function jsonHeaders(headersInit?: HeadersInit): Headers {
  const headers = new Headers(headersInit);
  if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  return headers;
}

async function apiFetch<T>(endpoint: string, options: RequestInit = {}): Promise<APIResponse<T>> {
  const headers = jsonHeaders(options.headers);
  const { response, sentSession } = await fetchSessionResponse(endpoint, { ...options, headers });
  const data = await parseApiResponse<T>(response);
  assertCurrentSession(sentSession);
  return data;
}

async function publicApiFetch<T>(endpoint: string, options: RequestInit = {}): Promise<APIResponse<T>> {
  const headers = jsonHeaders(options.headers);
  headers.delete('Authorization');
  return parseApiResponse<T>(await fetch(apiEndpoint(endpoint), { ...options, headers }));
}

async function parseApiResponse<T>(response: Response): Promise<APIResponse<T>> {
  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    const text = await response.text();
    throw new APIError(text.trim() || `HTTP Error ${response.status}`, response.status);
  }

  let data: APIResponse<T>;
  try {
    data = await response.json();
  } catch (err) {
    throw new APIError('Invalid JSON response from server', response.status);
  }

  if (!response.ok || !data.success) {
    throw new APIError(data.message || 'Request failed', response.status, data.error);
  }

  return data;
}

export class APIError extends Error {
  status: number;
  error?: { code: string; details?: Record<string, string> };

  constructor(message: string, status: number, error?: any) {
    super(message);
    this.name = 'APIError';
    this.status = status;
    this.error = error;
  }
}

// ─── Auth API ────────────────────────────────────────────────────────

export async function login(email: string, password: string): Promise<LoginResult> {
  const res = await publicApiFetch<LoginResult>('/api/v1/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  });
  return res.data;
}

export async function register(payload: any): Promise<LoginResult> {
  const res = await publicApiFetch<LoginResult>('/api/v1/auth/register', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return res.data;
}

export async function getCurrentUser(): Promise<User> {
  const res = await apiFetch<User>('/api/v1/auth/me');
  return res.data;
}

export async function updateProfile(payload: {
  name: string;
  phone_number?: string;
  address?: string;
  province?: string;
  city?: string;
  regency?: string;
  village?: string;
  zip_code?: string;
}): Promise<User> {
  const res = await apiFetch<User>('/api/v1/auth/me', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
  return res.data;
}

export async function logout(): Promise<void> {
  await apiFetch('/api/v1/auth/logout', { method: 'POST' });
}

export async function sendOTP(email: string): Promise<void> {
  await publicApiFetch('/api/v1/auth/send-otp', {
    method: 'POST',
    body: JSON.stringify({ email }),
  });
}

export async function verifyOTP(email: string, code: string): Promise<void> {
  await publicApiFetch('/api/v1/auth/verify-otp', {
    method: 'POST',
    body: JSON.stringify({ email, code }),
  });
}

export async function requestPasswordReset(email: string): Promise<void> {
  await publicApiFetch('/api/v1/auth/forgot-password', {
    method: 'POST',
    body: JSON.stringify({ email }),
  });
}

export async function resetPassword(payload: any): Promise<void> {
  await publicApiFetch('/api/v1/auth/reset-password', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

// ─── Auth Helpers ────────────────────────────────────────────────────

export function isAuthenticated(): boolean {
  return !!getToken();
}

// ─── Books API ───────────────────────────────────────────────────────

export async function getBooks(filter: BookFilter = {}): Promise<{ books: Book[]; meta: PaginationMeta }> {
  const params = new URLSearchParams();
  if (filter.page) params.set('page', String(filter.page));
  if (filter.per_page) params.set('per_page', String(filter.per_page));
  if (filter.status) params.set('status', filter.status);
  if (filter.category_id) params.set('category_id', filter.category_id);
  if (filter.badge) params.set('badge', filter.badge);
  if (filter.search) params.set('search', filter.search);
  if (filter.min_price) params.set('min_price', String(filter.min_price));
  if (filter.max_price) params.set('max_price', String(filter.max_price));
  if (filter.max_rating) params.set('max_rating', String(filter.max_rating));
  if (filter.sort) params.set('sort', filter.sort);

  const query = params.toString();
  const res = await publicApiFetch<Book[]>(`/api/v1/books${query ? '?' + query : ''}`);
  return {
    books: res.data || [],
    meta: res.meta || { page: 1, per_page: 12, total: 0, total_pages: 0 },
  };
}

export async function getBook(id: string): Promise<Book> {
  const res = await publicApiFetch<Book>(`/api/v1/books/${id}`);
  return res.data;
}

export async function getOrders(filter: OrderFilter = {}): Promise<{ orders: Order[]; meta: PaginationMeta }> {
  const params = new URLSearchParams();
  if (filter.page) params.set('page', String(filter.page));
  if (filter.per_page) params.set('per_page', String(filter.per_page));
  if (filter.status) params.set('status', filter.status);
  if (filter.search) params.set('search', filter.search);

  const query = params.toString();
  const res = await apiFetch<Order[]>(`/api/v1/orders${query ? '?' + query : ''}`);
  return {
    orders: res.data || [],
    meta: res.meta || { page: 1, per_page: 10, total: 0, total_pages: 0 },
  };
}

export async function createOrder(payload: CreateOrderPayload): Promise<Order> {
  const res = await apiFetch<Order>('/api/v1/customer/orders', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return res.data;
}

export async function createAdminOrder(payload: CreateOrderPayload): Promise<Order> {
  const res = await apiFetch<Order>('/api/v1/orders', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return res.data;
}

export async function getOrder(id: string): Promise<Order> {
  const res = await apiFetch<Order>(`/api/v1/orders/${id}`);
  return res.data;
}

export async function getPublicInvoice(idOrInvoice: string): Promise<Order> {
  const res = await publicApiFetch<Order>(`/api/v1/invoices/${encodeURIComponent(idOrInvoice)}`);
  return res.data;
}

export async function getCustomerOrders(filter: OrderFilter = {}): Promise<{ orders: Order[]; meta: PaginationMeta }> {
  const params = new URLSearchParams();
  if (filter.page) params.set('page', String(filter.page));
  if (filter.per_page) params.set('per_page', String(filter.per_page));
  if (filter.status) params.set('status', filter.status);
  if (filter.search) params.set('search', filter.search);

  const query = params.toString();
  const res = await apiFetch<Order[]>(`/api/v1/customer/orders${query ? '?' + query : ''}`);
  return {
    orders: res.data || [],
    meta: res.meta || { page: 1, per_page: 10, total: 0, total_pages: 0 },
  };
}

export async function getCustomerOrder(id: string): Promise<Order> {
  const res = await apiFetch<Order>(`/api/v1/customer/orders/${id}`);
  return res.data;
}

export async function checkCustomerOrderPayment(id: string): Promise<{ status: string; paid: boolean }> {
  const res = await apiFetch<{ status: string; paid: boolean }>(`/api/v1/customer/orders/${id}/check-payment`, {
    method: 'POST'
  });
  return res.data;
}

export async function confirmCustomerOrderPayment(id: string): Promise<Order> {
  const res = await apiFetch<Order>(`/api/v1/customer/orders/${id}/confirm-payment`, {
    method: 'POST'
  });
  return res.data;
}

export async function confirmAdminOrderPayment(id: string): Promise<Order> {
  const res = await apiFetch<Order>(`/api/v1/orders/${id}/confirm-payment`, {
    method: 'POST'
  });
  return res.data;
}

export async function updateOrderStatus(id: string, status: string): Promise<Order> {
  const res = await apiFetch<Order>(`/api/v1/orders/${id}/status`, {
    method: 'PUT',
    body: JSON.stringify({ status })
  });
  return res.data;
}

export async function deleteOrder(id: string): Promise<void> {
  await apiFetch(`/api/v1/orders/${id}`, { method: 'DELETE' });
}

export async function createBook(book: Partial<Book>): Promise<Book> {
  const res = await apiFetch<Book>('/api/v1/books', {
    method: 'POST',
    body: JSON.stringify(book),
  });
  return res.data;
}

export async function updateBook(id: string, book: Partial<Book>): Promise<Book> {
  const res = await apiFetch<Book>(`/api/v1/books/${id}`, {
    method: 'PUT',
    body: JSON.stringify(book),
  });
  return res.data;
}

export async function deleteBook(id: string): Promise<void> {
  await apiFetch(`/api/v1/books/${id}`, { method: 'DELETE' });
}

export async function createCustomerBook(payload: Partial<Book>): Promise<Book> {
  const res = await apiFetch<Book>('/api/v1/customer/books', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return res.data;
}

export async function updateCustomerBook(id: string, payload: Partial<Book>): Promise<Book> {
  const res = await apiFetch<Book>(`/api/v1/customer/books/${id}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
  return res.data;
}

export async function validateBook(id: string, status: 'approved' | 'rejected', notes?: string): Promise<Book> {
  const res = await apiFetch<Book>(`/api/v1/books/${id}/validate`, {
    method: 'POST',
    body: JSON.stringify({ status, notes: notes || '' }),
  });
  return res.data;
}

// ─── Services API ────────────────────────────────────────────────────

export async function getServices(activeOnly = true): Promise<Service[]> {
  const res = await publicApiFetch<Service[]>(`/api/v1/services?active_only=${activeOnly}`);
  return res.data || [];
}

export async function getService(id: string): Promise<Service> {
  const res = await publicApiFetch<Service>(`/api/v1/services/${id}`);
  return res.data;
}

export async function createService(payload: Omit<Service, 'id' | 'created_at' | 'updated_at'>): Promise<Service> {
  const res = await apiFetch<Service>('/api/v1/services', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return res.data;
}

export async function updateService(id: string, payload: Partial<Omit<Service, 'id' | 'created_at' | 'updated_at'>>): Promise<Service> {
  const res = await apiFetch<Service>(`/api/v1/services/${id}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
  return res.data;
}

export async function deleteService(id: string): Promise<void> {
  await apiFetch(`/api/v1/services/${id}`, { method: 'DELETE' });
}

// ─── Core Services (Layanan Kami) API ────────────────────────────────

export async function getCoreServices(): Promise<CoreService[]> {
  const res = await publicApiFetch<CoreService[]>('/api/v1/core-services');
  return res.data;
}

export async function createCoreService(data: Partial<CoreService>): Promise<CoreService> {
  const res = await apiFetch<CoreService>('/api/v1/core-services', {
    method: 'POST',
    body: JSON.stringify(data),
  });
  return res.data;
}

export async function updateCoreService(id: string, data: Partial<CoreService>): Promise<CoreService> {
  const res = await apiFetch<CoreService>(`/api/v1/core-services/${id}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
  return res.data;
}

export async function deleteCoreService(id: string): Promise<void> {
  await apiFetch(`/api/v1/core-services/${id}`, { method: 'DELETE' });
}

// --- Categories API ------------------------------------------

export interface Category {
  id: string;
  name: string;
  slug?: string;
  description?: string;
  created_at: string;
  updated_at: string;
}

export async function getCategories(): Promise<Category[]> {
  const res = await publicApiFetch<Category[]>('/api/v1/categories');
  return res.data || [];
}

export async function getCategory(id: string): Promise<Category> {
  const res = await publicApiFetch<Category>(`/api/v1/categories/${id}`);
  return res.data;
}

export async function createCategory(payload: Pick<Category, 'name'>): Promise<Category> {
  const res = await apiFetch<Category>('/api/v1/categories', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return res.data;
}

export async function updateCategory(id: string, payload: Partial<Pick<Category, 'name'>>): Promise<Category> {
  const res = await apiFetch<Category>(`/api/v1/categories/${id}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
  return res.data;
}

export async function deleteCategory(id: string): Promise<void> {
  await apiFetch(`/api/v1/categories/${id}`, { method: 'DELETE' });
}

// --- Upload API ----------------------------------------------

export interface UploadResult {
  url: string;
  filename: string;
  size: number;
}

export async function uploadImage(file: File): Promise<UploadResult> {
  const formData = new FormData();
  formData.append('image', file);

  const { response, sentSession } = await fetchSessionResponse('/api/v1/upload', {
    method: 'POST',
    body: formData,
  });

  const data = await response.json();
  if (!response.ok || !data.success) {
    throw new Error(data.message || 'Failed to upload image');
  }

  assertCurrentSession(sentSession);
  return data.data;
}

export async function uploadDraft(file: File, orderId: string): Promise<UploadResult> {
  const formData = new FormData();
  formData.append('draft', file);
  formData.append('order_id', orderId);

  const { response, sentSession } = await fetchSessionResponse('/api/v1/upload/draft', {
    method: 'POST',
    body: formData,
  });

  const data = await response.json();
  if (!response.ok || !data.success) {
    throw new Error(data.message || 'Failed to upload draft');
  }

  assertCurrentSession(sentSession);
  return data.data;
}

// --- Users API ----------------------------------------------

export async function getUsers(): Promise<User[]> {
  const res = await apiFetch<User[]>('/api/v1/users');
  return res.data || [];
}

export async function createUser(payload: Partial<User>): Promise<User> {
  const res = await apiFetch<User>('/api/v1/users', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return res.data;
}

export async function updateUser(id: string, payload: Partial<User>): Promise<User> {
  const res = await apiFetch<User>(`/api/v1/users/${id}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
  return res.data;
}

export async function deleteUser(id: string): Promise<void> {
  await apiFetch(`/api/v1/users/${id}`, { method: 'DELETE' });
}

// --- Reviews API ----------------------------------------------

export interface Review {
  id: string;
  user_id: string;
  order_id: string;
  invoice?: string;
  service_id: string[];
  book_id: string[];
  details: Record<string, string>;
  rating: Record<string, number>;
  created_at: string;
  updated_at: string;
}

export async function getReviews(page = 1, limit = 10): Promise<{ reviews: Review[]; meta: PaginationMeta }> {
  const res = await publicApiFetch<Review[]>(`/api/v1/reviews?page=${page}&per_page=${limit}`);
  return {
    reviews: res.data || [],
    meta: res.meta || { page, per_page: limit, total: 0, total_pages: 0 },
  };
}

export async function getReview(id: string): Promise<Review> {
  const res = await publicApiFetch<Review>(`/api/v1/reviews/${id}`);
  return res.data;
}

export async function createReview(payload: Partial<Review>): Promise<Review> {
  const res = await apiFetch<Review>('/api/v1/reviews', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return res.data;
}

export async function updateReview(id: string, payload: Partial<Review>): Promise<Review> {
  const res = await apiFetch<Review>(`/api/v1/reviews/${id}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
  return res.data;
}

export async function deleteReview(id: string): Promise<void> {
  await apiFetch(`/api/v1/reviews/${id}`, { method: 'DELETE' });
}

export async function cancelCustomerOrder(id: string) {
  const res = await apiFetch<any>(`/api/v1/customer/orders/${id}/cancel`, {
    method: "POST",
  });
  return res.data;
}

// --- Settings API ----------------------------------------------

export interface Settings {
  origin_village_code: string;
  tax: number;
  service_fee: number;
  discount: number;
  origin_phone?: string;
  origin_address?: string;
  origin_province?: string;
  origin_city?: string;
  origin_district?: string;
  origin_zip_code?: string;
  bank_name?: string;
  bank_account_number?: string;
  bank_account_holder?: string;
}

export const settingsApi = {
  get: async (): Promise<{ data: Settings }> => {
    return publicApiFetch<Settings>('/api/v1/settings');
  },
  update: async (payload: Partial<Settings>): Promise<{ success: boolean; message: string }> => {
    return apiFetch<void>('/api/v1/settings', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }
};

export const shippingApi = {
  calculateCost: async (destinationVillageCode: string, weightKg: number): Promise<any> => {
    return apiFetch<any>('/api/v1/customer/shipping-cost', {
      method: 'POST',
      body: JSON.stringify({
        destination_village_code: destinationVillageCode,
        weight_kg: weightKg
      })
    });
  }
};

export interface RegionOption {
  code: string;
  name: string;
  postal_codes?: string[];
}

export async function getProvinces(): Promise<RegionOption[]> {
  const res = await publicApiFetch<RegionOption[]>('/api/v1/regions/provinces');
  return res.data || [];
}

export async function getRegencies(provinceCode: string): Promise<RegionOption[]> {
  const res = await publicApiFetch<RegionOption[]>(`/api/v1/regions/provinces/${provinceCode}/regencies`);
  return res.data || [];
}

export async function getDistricts(regencyCode: string): Promise<RegionOption[]> {
  const res = await publicApiFetch<RegionOption[]>(`/api/v1/regions/regencies/${regencyCode}/districts`);
  return res.data || [];
}

export async function getVillages(districtCode: string): Promise<RegionOption[]> {
  const res = await publicApiFetch<RegionOption[]>(`/api/v1/regions/districts/${districtCode}/villages`);
  return res.data || [];
}

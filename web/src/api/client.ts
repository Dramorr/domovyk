import type { components } from "./schema";

type S = components["schemas"];
export type Me = S["MeOut"];
export type User = S["UserOut"];
export type AuthState = S["AuthState"];
export type Registration = S["RegistrationIn"];
export type Mode = S["AppMode"];
export type TenantProfile = S["TenantProfile"];
export type Personal = S["PersonalOut"];
export type PersonalIn = S["PersonalIn"];
export type AddressCandidate = S["AddressCandidate"];
export type City = S["CityOut"];
export type PropertyCreate = S["PropertyCreate"];
export type PropertyUpdate = S["PropertyUpdate"];
export type PropertyDetails = S["PropertyDetails-Input"];
export type Property = S["PropertyOut"];
export type Unit = S["UnitOut"];
export type Photo = S["PhotoOut"];
export type Ownership = S["OwnershipOut"];
export type Verification = S["VerificationOut"];
export type QueueItem = S["QueueItem"];
export type Lease = S["LeaseOut"];
export type LeaseSummary = S["LeaseSummary"];
export type LeaseCreate = S["LeaseCreate"];
export type LeaseConditions = S["LeaseConditions"];
export type LeaseTerms = S["LeaseTerms"];
export type Invite = S["InviteOut"];
export type RentOffer = S["RentOfferOut"];
export type TenantCard = S["TenantCard"];
export type PayMethod = S["PayMethod"];
export type RentOfferIn = S["RentOfferIn"];
export type InvitePreview = S["InvitePreview"];
export type Message = S["MessageOut"];
export type MessagesPage = S["MessagesPage"];
export type NotifyPrefs = S["LeaseNotificationPrefs"];
export type VerificationCase = S["VerificationCase"];
export type OwnershipReading = S["OwnershipReading"];
export type OwnershipFlag = S["OwnershipFlag"];
export type ContractState = S["ContractState"];
export type ContractParty = S["PartyOut"];
export type SignatureCase = S["SignatureCase"];
export type PaymentsOverview = S["PaymentsOverview"];
export type Charge = S["ChargeOut"];
export type PaymentItem = S["PaymentOut"];
export type PayInfo = S["PayInfo"];
export type MetersOverview = S["MetersOverview"];
export type Meter = S["MeterOut"];
export type MeterIn = S["MeterIn"];
export type MeterKind = S["MeterKind"];
export type Reading = S["ReadingOut"];
export type ReadingResult = S["ReadingResult"];
export type Provider = S["ProviderOut"];
export type UtilityChargeIn = S["UtilityChargeIn"];
export type PropertyIncome = S["PropertyIncome"];
export type Upcoming = S["UpcomingOut"];
export type Guide = S["GuideOut"];
export type GuideItem = S["GuideItem"];
export type GuideTopic = S["GuideTopic"];
export type MoveIn = S["MoveInOut"];
export type MoveInPhoto = S["MoveInPhoto"];
export type Listing = S["ListingOut"];
export type BlockedListing = S["BlockedListing"];
export type ListingIn = S["ListingIn"];
export type ListingState = S["ListingState"];
export type ListingStatus = S["ListingStatus"];
export type SearchIn = S["SearchIn"];
export type SearchOptions = S["SearchOptions"];
export type SearchPage = S["SearchPage"];
export type ListingSummary = S["ListingSummary"];
export type MapPin = S["MapPin"];
export type ListingCard = S["ListingCard"];
export type Amenity = S["Amenity"];
export type Application = S["ApplicationOut"];
export type ApplicationCard = S["ApplicationCard"];
export type ShowingsBoard = S["ShowingsBoard"];
export type ShowingCalendar = S["ShowingCalendar"];
export type ShowingAnswer = S["ShowingAnswer"];
export type DeclineReason = S["DeclineReason"];
export type NotificationFeed = S["FeedOut"];
export type NowOut = S["NowOut"];
export type Attention = S["AttentionOut"];
export type PropertyOverview = S["PropertyOverview"];
export type LeaseOverview = S["LeaseOverview"];
export type NotificationItem = S["FeedItemOut"];
/** Чат оренди або заявки — однакові запити, різна адреса. */
export type ChatSource = { kind: "lease" | "application"; id: string };

export type ApiErrorKind = "no_api" | "unauthorized" | "network" | "server" | "unavailable" | "domain";

export class ApiFailure extends Error {
  constructor(
    public readonly kind: ApiErrorKind,
    /** Код доменної помилки з бекенду (`banned`, `invalid_input`, …). */
    public readonly code?: string,
    public readonly field?: string,
    /** Уточнення доменної помилки (напр. чому запрошення недійсне). */
    public readonly reason?: string,
  ) {
    super(code ?? kind);
  }
}

// Значення-заглушка (напр. TODO у змінних GitHub) = API ще не налаштовано.
const RAW_API_URL = (import.meta.env.VITE_API_URL as string | undefined) ?? "";
const API_URL = /^https?:\/\/[^\s/]+/.test(RAW_API_URL) ? RAW_API_URL.replace(/\/$/, "") : "";

export function apiConfigured(): boolean {
  return API_URL !== "";
}

// ---------------------------------------------------------------- сесія (ADR 0054)

// Підпис Telegram — лише доказ «це мій Telegram» до входу; в застосунок пускає власна сесія.
let proof = "";
let sessionKey = "domovyk:session:web";
let token: string | null = null;
let onLost: () => void = () => undefined;

/** У кожного Telegram-акаунта на цьому телефоні — своя сесія: сховище в них спільне. */
export function restoreSession(initData: string, telegramId: number | undefined, lost: () => void): boolean {
  proof = initData;
  onLost = lost;
  sessionKey = `domovyk:session:${telegramId ?? "web"}`;
  try {
    token = localStorage.getItem(sessionKey);
  } catch {
    token = null; // сховище вимкнено: сесія проживе, поки відкрито сторінку
  }
  return token !== null;
}

export function startSession(session: { token: string }): void {
  token = session.token;
  try {
    localStorage.setItem(sessionKey, token);
  } catch {
    // див. restoreSession
  }
}

export function endSession(): void {
  token = null;
  try {
    localStorage.removeItem(sessionKey);
  } catch {
    // див. restoreSession
  }
}

const sessionHeaders = () => ({
  ...(token ? { Authorization: `Bearer ${token}` } : {}),
  // Безкоштовний ngrok інакше віддає HTML-попередження замість відповіді API.
  "ngrok-skip-browser-warning": "1",
});

/** 401 із сесією — вона скінчилась або її закрили на іншому пристрої: повертаємо на вхід. */
function unauthorized(used: string | null): never {
  if (used && used === token) {
    endSession();
    onLost();
  }
  throw new ApiFailure("unauthorized");
}

async function request<T>(method: string, path: string, body?: unknown, withProof = false): Promise<T> {
  if (!apiConfigured()) throw new ApiFailure("no_api");
  const used = withProof ? null : token;
  const isForm = body instanceof FormData;
  let response: Response;
  try {
    response = await fetch(API_URL + path, {
      method,
      headers: {
        ...sessionHeaders(),
        ...(withProof ? { Authorization: `tma ${proof}` } : {}),
        // Для FormData заголовок із boundary ставить сам браузер.
        ...(body === undefined || isForm ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
    });
  } catch {
    throw new ApiFailure("network");
  }
  if (response.status === 401) unauthorized(used);
  if (response.status === 204) return undefined as T;
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const err = data as { error?: string; field?: string; reason?: string } | null;
    if (response.status === 503) throw new ApiFailure("unavailable", err?.error);
    if (err?.error) throw new ApiFailure("domain", err.error, err.field, err.reason);
    if (response.status === 422) throw new ApiFailure("domain", "invalid_input");
    throw new ApiFailure("server");
  }
  return data as T;
}

/** Файл квитанції для перегляду (PDF або фото). */
async function requestFile(path: string): Promise<{ data: ArrayBuffer; mime: string }> {
  if (!apiConfigured()) throw new ApiFailure("no_api");
  const used = token;
  let response: Response;
  try {
    response = await fetch(API_URL + path, {
      headers: sessionHeaders(),
    });
  } catch {
    throw new ApiFailure("network");
  }
  if (response.status === 401) unauthorized(used);
  if (!response.ok) throw new ApiFailure(response.status === 404 ? "domain" : "server", "not_found");
  return { data: await response.arrayBuffer(), mime: response.headers.get("Content-Type") ?? "" };
}

/** PDF для перегляду в застосунку (договір або чернетка). */
async function requestPdf(path: string): Promise<{ data: ArrayBuffer; draft: boolean }> {
  if (!apiConfigured()) throw new ApiFailure("no_api");
  const used = token;
  let response: Response;
  try {
    response = await fetch(API_URL + path, {
      headers: sessionHeaders(),
    });
  } catch {
    throw new ApiFailure("network");
  }
  if (response.status === 401) unauthorized(used);
  if (!response.ok) {
    const err = (await response.json().catch(() => null)) as { error?: string } | null;
    if (response.status === 503) throw new ApiFailure("unavailable", err?.error);
    if (err?.error) throw new ApiFailure("domain", err.error);
    throw new ApiFailure("server");
  }
  return { data: await response.arrayBuffer(), draft: response.headers.get("X-Contract-Draft") === "1" };
}

const p = (id: string) => `/api/v1/properties/${encodeURIComponent(id)}`;
const a = (id: string) => `/api/v1/applications/${encodeURIComponent(id)}`;
const chatBase = (src: ChatSource) =>
  src.kind === "lease" ? `/api/v1/leases/${encodeURIComponent(src.id)}` : a(src.id);
const l = (id: string) => `/api/v1/leases/${encodeURIComponent(id)}`;
const c = (id: string) => `/api/v1/contracts/${encodeURIComponent(id)}`;
const v = (id: string) => `/api/v1/moderation/ownership/${encodeURIComponent(id)}`;

export const api = {
  me: () => request<Me>("GET", "/api/v1/me"),
  authState: () => request<AuthState>("GET", "/api/v1/auth/state", undefined, true),
  register: (body: Registration) => request<S["SessionOut"]>("POST", "/api/v1/auth/register", body, true),
  resetPassword: (body: S["NewPasswordIn"]) => request<S["SessionOut"]>("POST", "/api/v1/auth/password", body, true),
  login: (body: S["LoginIn"]) => request<S["SessionOut"]>("POST", "/api/v1/auth/login", body),
  logout: () => request<void>("POST", "/api/v1/auth/logout"),
  changePassword: (body: S["ChangePasswordIn"]) => request<void>("PUT", "/api/v1/me/password", body),
  rename: (display_name: string) => request<User>("PATCH", "/api/v1/me", { display_name }),
  setMode: (mode: Mode) => request<User>("PUT", "/api/v1/me/mode", { mode }),
  deleteAccount: () => request<void>("DELETE", "/api/v1/me"),
  personal: () => request<Personal>("GET", "/api/v1/me/personal"),
  savePersonal: (body: PersonalIn) => request<Personal>("PUT", "/api/v1/me/personal", body),
  uploadAvatar: (data: Blob) => {
    const form = new FormData();
    form.append("file", data, "avatar.jpg");
    return request<User>("PUT", "/api/v1/me/avatar", form);
  },
  removeAvatar: () => request<User>("DELETE", "/api/v1/me/avatar"),
  /** Аватар будь-кого: шлях з версією, щоб нове фото не бралось із кешу. */
  avatarFile: (userId: string, version: string) =>
    requestFile(`/api/v1/users/${encodeURIComponent(userId)}/avatar?v=${encodeURIComponent(version)}`),
  tenantProfile: () => request<TenantProfile>("GET", "/api/v1/me/tenant-profile"),
  saveTenantProfile: (body: TenantProfile) =>
    request<TenantProfile>("PUT", "/api/v1/me/tenant-profile", body),

  // Об'єкти (M2)
  cities: () => request<City[]>("GET", "/api/v1/cities"),
  streets: (q: string, city?: string) =>
    request<string[]>("GET", `/api/v1/streets?q=${encodeURIComponent(q)}${city ? `&city=${encodeURIComponent(city)}` : ""}`),
  searchAddress: (q: string, city?: string) =>
    request<AddressCandidate[]>(
      "GET",
      `/api/v1/addresses?q=${encodeURIComponent(q)}${city ? `&city=${encodeURIComponent(city)}` : ""}`,
    ),
  properties: () => request<Property[]>("GET", "/api/v1/properties"),
  createProperty: (body: PropertyCreate) => request<Property>("POST", "/api/v1/properties", body),
  property: (id: string) => request<Property>("GET", p(id)),
  updateProperty: (id: string, body: PropertyUpdate) => request<Property>("PUT", p(id), body),
  deleteProperty: (id: string) => request<void>("DELETE", p(id)),
  updateProfile: (id: string, body: PropertyDetails) => request<Property>("PUT", `${p(id)}/details`, body),
  photos: (id: string) => request<Photo[]>("GET", `${p(id)}/photos`),

  // Пошук і обране (M6, FR-SRC-1..6)
  searchOptions: (city?: string) =>
    request<SearchOptions>("GET", `/api/v1/search/options${city ? `?city=${encodeURIComponent(city)}` : ""}`),
  search: (body: SearchIn) => request<SearchPage>("POST", "/api/v1/search", body),
  /** Той самий пошук позначками на карту: усі збіги одразу. */
  searchMap: (body: SearchIn) => request<MapPin[]>("POST", "/api/v1/search/map", body),
  /** «Сповіщати про нові»: один фільтр на людину (ADR 0051). */
  searchAlert: () => request<S["SearchAlertOut"]>("GET", "/api/v1/search/alert"),
  setSearchAlert: (body: S["SearchAlertIn"]) => request<S["SearchAlertOut"]>("PUT", "/api/v1/search/alert", body),
  listingCard: (id: string) => request<ListingCard>("GET", `/api/v1/listings/${encodeURIComponent(id)}`),
  favorites: () => request<ListingSummary[]>("GET", "/api/v1/favorites"),
  addFavorite: (id: string) => request<void>("PUT", `/api/v1/favorites/${encodeURIComponent(id)}`),
  removeFavorite: (id: string) => request<void>("DELETE", `/api/v1/favorites/${encodeURIComponent(id)}`),

  // Оголошення (M6, FR-LST-1..5)
  myListings: () => request<Listing[]>("GET", "/api/v1/listings"),
  listing: (id: string) => request<ListingState>("GET", `${p(id)}/listing`),
  // Без тіла — ціна й умови з умов оренди квартири (ADR 0027).
  saveListing: (id: string) => request<ListingState>("PUT", `${p(id)}/listing`),
  // Умови оренди квартири й запрошення від неї (ADR 0027)
  rentOffer: (id: string) => request<RentOffer | null>("GET", `${p(id)}/rent-offer`),
  saveRentOffer: (id: string, body: RentOfferIn) => request<RentOffer>("PUT", `${p(id)}/rent-offer`, body),
  newPropertyInvite: (id: string) => request<Invite>("POST", `${p(id)}/invite`),
  revokePropertyInvite: (id: string) => request<void>("DELETE", `${p(id)}/invite`),
  saveLeaseAsOffer: (id: string) => request<RentOffer>("POST", `${l(id)}/save-as-offer`),
  publishListing: (id: string) => request<ListingState>("POST", `${p(id)}/listing/publish`),
  pauseListing: (id: string) => request<ListingState>("POST", `${p(id)}/listing/pause`),
  /** «Написати нам» (FR-BETA-3). */
  sendFeedback: (text: string) => request<void>("POST", "/api/v1/feedback", { text }),
  closeListing: (id: string) => request<ListingState>("POST", `${p(id)}/listing/close`),

  addPhoto: (id: string, data: Blob) => {
    const form = new FormData();
    form.append("file", data, "photo");
    return request<Photo[]>("POST", `${p(id)}/photos`, form);
  },
  deletePhoto: (id: string, photoId: string) =>
    request<Photo[]>("DELETE", `${p(id)}/photos/${encodeURIComponent(photoId)}`),
  coverPhoto: (id: string, photoId: string) =>
    request<Photo[]>("POST", `${p(id)}/photos/${encodeURIComponent(photoId)}/cover`),
  photoFile: (path: string) => requestFile(path),

  // Власність
  ownership: (id: string) => request<Ownership>("GET", `${p(id)}/ownership`),
  /** Файл уже прочитаний у пам'ять (див. readFile у Properties.tsx). */
  uploadDocument: (id: string, data: Blob, filename: string) => {
    const form = new FormData();
    form.append("file", data, filename);
    return request<Ownership>("POST", `${p(id)}/ownership/documents`, form);
  },
  removeDocument: (id: string, docId: string) =>
    request<Ownership>("DELETE", `${p(id)}/ownership/documents/${encodeURIComponent(docId)}`),
  submitOwnership: (id: string) => request<Ownership>("POST", `${p(id)}/ownership/submit`),
  devVerify: (id: string) => request<Ownership>("POST", `${p(id)}/ownership/dev-verify`),

  // Оплати (M5)
  payments: (leaseId: string) => request<PaymentsOverview>("GET", `${l(leaseId)}/payments`),
  payInfo: (chargeId: string) => request<PayInfo>("GET", `/api/v1/charges/${encodeURIComponent(chargeId)}/pay-info`),
  reportCash: (chargeId: string, amount: string, note?: string) =>
    request<PaymentsOverview>("POST", `/api/v1/charges/${encodeURIComponent(chargeId)}/cash`, { amount, note: note ?? null }),
  reportReceipt: (chargeId: string, data: Blob, filename: string, amount: string) => {
    const form = new FormData();
    form.append("file", data, filename);
    form.append("amount", amount);
    return request<PaymentsOverview>("POST", `/api/v1/charges/${encodeURIComponent(chargeId)}/receipt`, form);
  },
  markReceived: (chargeId: string, amount: string) =>
    request<PaymentsOverview>("POST", `/api/v1/charges/${encodeURIComponent(chargeId)}/received`, { amount, note: null }),
  decidePayment: (paymentId: string, accept: boolean, reason?: string) =>
    request<PaymentsOverview>("POST", `/api/v1/payments/${encodeURIComponent(paymentId)}/decision`, {
      accept,
      reason: reason ?? null,
    }),
  paymentReceipt: (paymentId: string) => requestFile(`/api/v1/payments/${encodeURIComponent(paymentId)}/receipt`),
  sendReceipt: (paymentId: string) =>
    request<S["SentOut"]>("POST", `/api/v1/payments/${encodeURIComponent(paymentId)}/send`),

  addUtilityCharge: (leaseId: string, body: UtilityChargeIn) =>
    request<PaymentsOverview>("POST", `${l(leaseId)}/utility-charges`, body),
  cancelCharge: (chargeId: string) =>
    request<PaymentsOverview>("DELETE", `/api/v1/charges/${encodeURIComponent(chargeId)}`),

  // Сторінка зданої квартири (ADR 0062)
  income: (propertyId: string) => request<PropertyIncome>("GET", `${p(propertyId)}/income`),
  propertyGuide: (propertyId: string) => request<Guide>("GET", `${p(propertyId)}/guide`),
  saveGuide: (propertyId: string, items: GuideItem[]) => request<Guide>("PUT", `${p(propertyId)}/guide`, { items }),
  leaseGuide: (leaseId: string) => request<Guide>("GET", `${l(leaseId)}/guide`),
  moveIn: (leaseId: string) => request<MoveIn>("GET", `${l(leaseId)}/move-in`),
  saveMoveIn: (leaseId: string, body: S["MoveInIn"]) => request<MoveIn>("PUT", `${l(leaseId)}/move-in`, body),
  addMoveInPhoto: (leaseId: string, data: Blob) => {
    const form = new FormData();
    form.append("file", data, "photo");
    return request<MoveIn>("POST", `${l(leaseId)}/move-in/photos`, form);
  },
  captionMoveInPhoto: (leaseId: string, photoId: string, caption: string | null) =>
    request<MoveIn>("PUT", `${l(leaseId)}/move-in/photos/${encodeURIComponent(photoId)}`, { caption }),
  deleteMoveInPhoto: (leaseId: string, photoId: string) =>
    request<MoveIn>("DELETE", `${l(leaseId)}/move-in/photos/${encodeURIComponent(photoId)}`),
  sendMoveIn: (leaseId: string) => request<MoveIn>("POST", `${l(leaseId)}/move-in/send`),
  reopenMoveIn: (leaseId: string) => request<MoveIn>("POST", `${l(leaseId)}/move-in/reopen`),
  confirmMoveIn: (leaseId: string, revision: number) => request<MoveIn>("POST", `${l(leaseId)}/move-in/confirm`, { revision }),

  // Лічильники (M5, FR-UTL)
  propertyMeters: (propertyId: string) => request<MetersOverview>("GET", `${p(propertyId)}/meters`),
  leaseMeters: (leaseId: string) => request<MetersOverview>("GET", `${l(leaseId)}/meters`),
  addMeter: (propertyId: string, body: MeterIn) => request<MetersOverview>("POST", `${p(propertyId)}/meters`, body),
  updateMeter: (meterId: string, body: MeterIn) =>
    request<MetersOverview>("PUT", `/api/v1/meters/${encodeURIComponent(meterId)}`, body),
  removeMeter: (meterId: string) => request<MetersOverview>("DELETE", `/api/v1/meters/${encodeURIComponent(meterId)}`),
  submitReading: (meterId: string, value: string, photo?: Blob) => {
    const form = new FormData();
    form.append("value", value);
    if (photo) form.append("photo", photo, "meter.jpg");
    return request<ReadingResult>("POST", `/api/v1/meters/${encodeURIComponent(meterId)}/readings`, form);
  },
  readingSent: (readingId: string) =>
    request<ReadingResult>("POST", `/api/v1/readings/${encodeURIComponent(readingId)}/sent`),
  deleteReading: (readingId: string) =>
    request<MetersOverview>("DELETE", `/api/v1/readings/${encodeURIComponent(readingId)}`),
  readingPhoto: (readingId: string) => requestFile(`/api/v1/readings/${encodeURIComponent(readingId)}/photo`),

  // Договори (M4)
  contract: (leaseId: string) => request<ContractState>("GET", `${l(leaseId)}/contract`),
  contractPreview: (leaseId: string) => requestPdf(`${l(leaseId)}/contract/preview`),
  generateContract: (leaseId: string) => request<ContractState>("POST", `${l(leaseId)}/contract/generate`),
  uploadExternal: (leaseId: string, data: Blob, filename: string) => {
    const form = new FormData();
    form.append("file", data, filename);
    return request<ContractState>("POST", `${l(leaseId)}/contract/external`, form);
  },
  uploadSignature: (contractId: string, data: Blob, filename: string) => {
    const form = new FormData();
    form.append("file", data, filename);
    return request<ContractState>("POST", `${c(contractId)}/signature`, form);
  },
  decideExternal: (contractId: string, accept: boolean) =>
    request<ContractState>("POST", `${c(contractId)}/external-decision`, { accept }),
  sendContract: (contractId: string, what: "pdf" | "package") =>
    request<S["SentOut"]>("POST", `${c(contractId)}/send`, { what }),
  /** Посилання для Telegram.WebApp.downloadFile: без авторизації, живе кілька хвилин. */
  contractDownloadLink: async (contractId: string, what: "pdf" | "package") => {
    const r = await request<S["DownloadLinkOut"]>("POST", `${c(contractId)}/download-link`, { what });
    return { url: API_URL + r.path, fileName: r.file_name };
  },
  blockedListings: () => request<BlockedListing[]>("GET", "/api/v1/moderation/listings/blocked"),
  blockListing: (id: string, reason: string) =>
    request<void>("POST", `/api/v1/moderation/listings/${encodeURIComponent(id)}/block`, { reason }),
  unblockListing: (id: string) => request<void>("POST", `/api/v1/moderation/listings/${encodeURIComponent(id)}/unblock`),
  signatureQueue: () => request<SignatureCase[]>("GET", "/api/v1/moderation/signatures"),
  signatureCase: (id: string) => request<SignatureCase>("GET", `/api/v1/moderation/signatures/${encodeURIComponent(id)}`),
  sendSignatureFiles: (id: string) =>
    request<S["SentOut"]>("POST", `/api/v1/moderation/signatures/${encodeURIComponent(id)}/send-files`),
  reviewSignature: (id: string, approve: boolean, reason?: string) =>
    request<SignatureCase>("POST", `/api/v1/moderation/signatures/${encodeURIComponent(id)}/review`, {
      approve,
      reason: reason ?? null,
    }),

  // Оренди (M3)
  leases: () => request<LeaseSummary[]>("GET", "/api/v1/leases"),
  lease: (id: string) => request<Lease>("GET", l(id)),
  leaseTenant: (id: string) => request<TenantCard>("GET", `${l(id)}/tenant`),
  leasePhotos: (id: string) => request<Photo[]>("GET", `${l(id)}/photos`),
  createLease: (body: LeaseCreate) => request<S["LeaseCreatedOut"]>("POST", "/api/v1/leases", body),
  updateConditions: (id: string, body: LeaseConditions) => request<Lease>("PUT", `${l(id)}/conditions`, body),
  acceptTerms: (id: string) => request<Lease>("POST", `${l(id)}/accept-terms`),
  requestChanges: (id: string, text: string) => request<Lease>("POST", `${l(id)}/request-changes`, { text }),
  leaveLease: (id: string) => request<void>("POST", `${l(id)}/leave`),
  cancelLease: (id: string) => request<Lease>("POST", `${l(id)}/cancel`),
  hideLease: (id: string) => request<void>("DELETE", l(id)),
  requestTermination: (id: string, date: string) =>
    request<Lease>("POST", `${l(id)}/termination`, { date }),
  withdrawTermination: (id: string) => request<Lease>("DELETE", `${l(id)}/termination`),
  proposeChanges: (id: string, body: S["ProposalIn"]) => request<Lease>("POST", `${l(id)}/proposal`, body),
  respondProposal: (id: string, accept: boolean) =>
    request<Lease>("POST", `${l(id)}/proposal/respond`, { accept }),
  newInvite: (id: string, role: Invite["role"]) => request<Invite>("POST", `${l(id)}/invites`, { role }),
  previewInvite: (token: string) => request<InvitePreview>("GET", `/api/v1/invites/${encodeURIComponent(token)}`),
  acceptInvite: (token: string) => request<Lease>("POST", `/api/v1/invites/${encodeURIComponent(token)}/accept`),
  messages: (src: ChatSource, afterId = 0) =>
    request<MessagesPage>("GET", `${chatBase(src)}/messages?after_id=${afterId}`),
  postMessage: (src: ChatSource, body: string) => request<Message>("POST", `${chatBase(src)}/messages`, { body }),
  markRead: (src: ChatSource, messageId: number) =>
    request<void>("POST", `${chatBase(src)}/read`, { message_id: messageId }),

  // Заявки (M6, FR-APP-1..3, 6)
  apply: (listingId: string, message: string | null) =>
    request<ApplicationCard>("POST", `/api/v1/listings/${encodeURIComponent(listingId)}/applications`, { message }),
  myApplications: () => request<Application[]>("GET", "/api/v1/applications"),
  incomingApplications: (propertyId?: string) =>
    request<Application[]>(
      "GET",
      `/api/v1/applications/incoming${propertyId ? `?property_id=${encodeURIComponent(propertyId)}` : ""}`,
    ),
  application: (id: string) => request<ApplicationCard>("GET", a(id)),
  /** Чи інша сторона зараз у застосунку (ADR 0048). */
  applicationOnline: (id: string) => request<S["PresenceOut"]>("GET", `${a(id)}/online`),
  leaseOnline: (id: string) => request<S["PresenceOut"]>("GET", `/api/v1/leases/${encodeURIComponent(id)}/online`),
  approveApplication: (id: string) => request<ApplicationCard>("POST", `${a(id)}/approve`),
  declineApplication: (id: string, reason: DeclineReason | null) =>
    request<ApplicationCard>("POST", `${a(id)}/decline`, { reason }),
  withdrawApplication: (id: string) => request<ApplicationCard>("POST", `${a(id)}/withdraw`),
  /** «Сформувати договір»: умови вже погоджено в заявці (ADR 0043). */
  leaseFromApplication: (id: string) => request<Lease>("POST", `${a(id)}/lease`),
  changeTerms: (id: string, body: S["ProposalIn"]) => request<ApplicationCard>("PUT", `${a(id)}/terms`, body),
  agreeTerms: (id: string, seen: S["ProposalIn"]) => request<ApplicationCard>("POST", `${a(id)}/terms/agree`, seen),
  answerTerms: (id: string, proposedAt: string, accept: boolean) =>
    request<ApplicationCard>("POST", `${a(id)}/terms/answer`, { accept, proposed_at: proposedAt }),

  // Огляди (M6.5, FR-APP-4, 5)
  showingsBoard: (propertyId: string) =>
    request<ShowingsBoard>("GET", `/api/v1/properties/${encodeURIComponent(propertyId)}/showings`),
  setShowingDay: (propertyId: string, body: S["DayIn"]) =>
    request<ShowingsBoard>("PUT", `/api/v1/properties/${encodeURIComponent(propertyId)}/showings/day`, body),
  setGroupShowings: (propertyId: string, group: boolean) =>
    request<ShowingsBoard>("PUT", `/api/v1/properties/${encodeURIComponent(propertyId)}/showings/group`, { group }),
  showingCalendar: (id: string) => request<ShowingCalendar>("GET", `${a(id)}/calendar`),
  proposeShowing: (id: string, body: S["SlotIn"]) => request<ApplicationCard>("POST", `${a(id)}/proposal`, body),
  withdrawProposal: (id: string) => request<ApplicationCard>("DELETE", `${a(id)}/proposal`),
  answerProposal: (id: string, startsAt: string, accept: boolean) =>
    request<ApplicationCard>("POST", `${a(id)}/proposal/${accept ? "accept" : "decline"}`, { starts_at: startsAt }),
  bookShowing: (id: string, slotId: string) => request<ApplicationCard>("POST", `${a(id)}/showing`, { slot_id: slotId }),
  cancelShowing: (id: string) => request<ApplicationCard>("POST", `${a(id)}/showing/cancel`),
  answerShowing: (id: string, answer: ShowingAnswer) =>
    request<ApplicationCard>("POST", `${a(id)}/showing/answer`, { answer }),
  // Етап і картка «Зараз» (ADR 0023)
  propertyOverview: (id: string) => request<PropertyOverview>("GET", `/api/v1/properties/${encodeURIComponent(id)}/overview`),
  leaseOverview: (id: string) => request<LeaseOverview>("GET", `${l(id)}/overview`),
  // Стрічка сповіщень (дзвіночок у шапці)
  notifications: () => request<NotificationFeed>("GET", "/api/v1/notifications"),
  /** Номер останньої події людини: змінився — екрану пора перечитати дані (live.ts). */
  pulse: () => request<S["PulseOut"]>("GET", "/api/v1/pulse"),
  notificationsUnread: () => request<S["UnreadOut"]>("GET", "/api/v1/notifications/unread"),
  // Що чекає дії в кожному режимі — крапка біля перемикача (ADR 0023).
  attention: () => request<Attention>("GET", "/api/v1/me/attention"),
  notificationsRead: () => request<void>("POST", "/api/v1/notifications/read"),
  notifyPrefs: (id: string) => request<NotifyPrefs>("GET", `${l(id)}/notifications`),
  setNotifyPrefs: (id: string, body: NotifyPrefs) => request<NotifyPrefs>("PUT", `${l(id)}/notifications`, body),

  // Модерація
  moderationSummary: () => request<S["ModerationSummaryOut"]>("GET", "/api/v1/moderation/summary"),
  ownershipQueue: () => request<QueueItem[]>("GET", "/api/v1/moderation/ownership"),
  ownershipCase: (vid: string) => request<VerificationCase>("GET", v(vid)),
  ownershipReading: (vid: string) => request<OwnershipReading>("GET", `${v(vid)}/reading`),
  sendDocuments: (vid: string) => request<S["SentOut"]>("POST", `${v(vid)}/send-documents`),
  approveOwnership: (vid: string, owner_name: string) =>
    request<VerificationCase>("POST", `${v(vid)}/approve`, { owner_name }),
  rejectOwnership: (vid: string, reason: string) =>
    request<VerificationCase>("POST", `${v(vid)}/reject`, { reason }),
};

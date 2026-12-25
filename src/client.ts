import { Http, type ClientOptions, type RawResponse, type RequestOptions, type Spec } from "./http.js";
import { multipart, prepareFile, prepareFiles, saveBytes, type FileInput } from "./files.js";
import { APIError, ConfigurationError, errorFor, type ErrorBody } from "./errors.js";

/** What events.list says while the events feed is not open for the account (the API answers 404 then). */
export const EVENTS_FEED_OFF =
  "The events feed is not open for your account yet. Webhooks still deliver every event. Write to ZuvoSign to have the feed opened.";
import type * as T from "./generated/types.js";

const enc = (id: string, what: string) => {
  if (typeof id !== "string" || !id) throw new ConfigurationError(`${what} is missing.`);
  return encodeURIComponent(id);
};
const idx = (n: number) => {
  if (!Number.isInteger(n) || n < 0) throw new ConfigurationError("A document index is a whole number from 0.");
  return String(n);
};

/** A page of a list. */
export interface Page<I> {
  object: "list";
  data: I[];
  has_more: boolean;
  next_cursor?: string | null;
}

type Lister<Q, I> = (query: Q, opts?: RequestOptions) => Promise<Page<I>>;

/** Every item of a cursor list, page by page, as one async iterable. */
export async function* paginate<Q extends { cursor?: string }, I>(list: Lister<Q, I>, query: Q, opts?: RequestOptions): AsyncGenerator<I> {
  let q: Q = { ...query };
  for (;;) {
    const page = await list(q, opts);
    for (const item of page.data) yield item;
    if (!page.has_more || !page.next_cursor) return;
    q = { ...q, cursor: page.next_cursor };
  }
}

abstract class Resource {
  constructor(protected readonly http: Http) {}
  protected call<R>(spec: Spec, opts?: RequestOptions): Promise<R> {
    return this.http.request<R>(spec, opts);
  }
}

export type CreateEnvelopeParams = T.PostEnvelopesBody & {
  /** Files to send with it, as multipart (a path, bytes, a Blob, a stream, or { data, name }). Up to 10. */
  files?: FileInput | FileInput[];
};

export class Envelopes extends Resource {
  /** Make an envelope: documents, people and fields, kept as a draft or sent at once (send: true). */
  async create(params: CreateEnvelopeParams, opts?: RequestOptions): Promise<T.PostEnvelopesResult> {
    const { files, ...body } = params;
    const list = await prepareFiles(files);
    if (list.length) return this.call({ method: "POST", path: "/v1/envelopes", form: multipart(list, body) }, opts);
    return this.call({ method: "POST", path: "/v1/envelopes", json: body }, opts);
  }
  /** One page of envelopes, newest first. */
  async list(query: T.GetEnvelopesQuery = {}, opts?: RequestOptions): Promise<T.GetEnvelopesResult> {
    return this.call({ method: "GET", path: "/v1/envelopes", query }, opts);
  }
  /** Every envelope that matches, across pages: for await (const e of client.envelopes.listAll()) ... */
  listAll(query: Omit<T.GetEnvelopesQuery, "cursor"> = {}, opts?: RequestOptions): AsyncGenerator<T.Envelope> {
    return paginate((q, o) => this.list(q, o), query as T.GetEnvelopesQuery, opts);
  }
  async get(id: string, opts?: RequestOptions): Promise<T.GetEnvelopesByIdResult> {
    return this.call({ method: "GET", path: `/v1/envelopes/${enc(id, "The envelope id")}` }, opts);
  }
  /** Change a draft's settings, or any envelope's external_id and metadata. */
  async update(id: string, body: T.PatchEnvelopesByIdBody, opts?: RequestOptions): Promise<T.PatchEnvelopesByIdResult> {
    return this.call({ method: "PATCH", path: `/v1/envelopes/${enc(id, "The envelope id")}`, json: body }, opts);
  }
  /** Delete a draft or a finished envelope. One still waiting for signatures answers 409: void it first. */
  async delete(id: string, opts?: RequestOptions): Promise<T.DeleteEnvelopesByIdResult> {
    return this.call({ method: "DELETE", path: `/v1/envelopes/${enc(id, "The envelope id")}` }, opts);
  }
  /** Add a document to a draft. */
  async addDocument(id: string, file: FileInput, opts?: RequestOptions): Promise<T.PostEnvelopesByIdDocumentsResult> {
    const f = await prepareFile(file);
    return this.call({ method: "POST", path: `/v1/envelopes/${enc(id, "The envelope id")}/documents`, form: multipart([f], undefined) }, opts);
  }
  async removeDocument(id: string, index: number, opts?: RequestOptions): Promise<T.DeleteEnvelopesByIdDocumentsByIndexResult> {
    return this.call({ method: "DELETE", path: `/v1/envelopes/${enc(id, "The envelope id")}/documents/${idx(index)}` }, opts);
  }
  /** Replace every field of a draft. */
  async setFields(id: string, body: T.PutEnvelopesByIdFieldsBody, opts?: RequestOptions): Promise<T.PutEnvelopesByIdFieldsResult> {
    return this.call({ method: "PUT", path: `/v1/envelopes/${enc(id, "The envelope id")}/fields`, json: body }, opts);
  }
  /** Put labels on an envelope ({ add: [...] }) or take them off ({ remove: [...] }). Turned on per account. */
  async setLabels(id: string, body: T.PostEnvelopesByIdLabelsBody, opts?: RequestOptions): Promise<T.PostEnvelopesByIdLabelsResult> {
    return this.call({ method: "POST", path: `/v1/envelopes/${enc(id, "The envelope id")}/labels`, json: body }, opts);
  }
  /** Turn a document's own PDF form fields into fields for one person. */
  async useFormFields(id: string, index: number, body: T.PostEnvelopesByIdDocumentsByIndexUseFormFieldsBody, opts?: RequestOptions): Promise<T.PostEnvelopesByIdDocumentsByIndexUseFormFieldsResult> {
    return this.call({ method: "POST", path: `/v1/envelopes/${enc(id, "The envelope id")}/documents/${idx(index)}/use-form-fields`, json: body }, opts);
  }
  async send(id: string, opts?: RequestOptions): Promise<T.PostEnvelopesByIdSendResult> {
    return this.call({ method: "POST", path: `/v1/envelopes/${enc(id, "The envelope id")}/send` }, opts);
  }
  /** Send later (send_at), or cancel a scheduled send (send_at: null). */
  async schedule(id: string, body: T.PostEnvelopesByIdScheduleBody, opts?: RequestOptions): Promise<T.PostEnvelopesByIdScheduleResult> {
    return this.call({ method: "POST", path: `/v1/envelopes/${enc(id, "The envelope id")}/schedule`, json: body }, opts);
  }
  /** Revoke a sent envelope. */
  async void(id: string, body: T.PostEnvelopesByIdVoidBody = {}, opts?: RequestOptions): Promise<T.PostEnvelopesByIdVoidResult> {
    return this.call({ method: "POST", path: `/v1/envelopes/${enc(id, "The envelope id")}/void`, json: body }, opts);
  }
  async remind(id: string, body: T.PostEnvelopesByIdRemindBody = {}, opts?: RequestOptions): Promise<T.PostEnvelopesByIdRemindResult> {
    return this.call({ method: "POST", path: `/v1/envelopes/${enc(id, "The envelope id")}/remind`, json: body }, opts);
  }
  /** A new draft from a declined, revoked or expired envelope. */
  async correct(id: string, opts?: RequestOptions): Promise<T.PostEnvelopesByIdCorrectResult> {
    return this.call({ method: "POST", path: `/v1/envelopes/${enc(id, "The envelope id")}/correct` }, opts);
  }
  /** The envelope's audit events. */
  async events(id: string, opts?: RequestOptions): Promise<T.GetEnvelopesByIdEventsResult> {
    return this.call({ method: "GET", path: `/v1/envelopes/${enc(id, "The envelope id")}/events` }, opts);
  }
  /** The file: signed (default), original, audit_trail or zip. Returns the bytes. */
  async download(id: string, query: T.GetEnvelopesByIdDownloadQuery = {}, opts?: RequestOptions): Promise<Uint8Array> {
    return this.call({ method: "GET", path: `/v1/envelopes/${enc(id, "The envelope id")}/download`, query, bytes: true }, opts);
  }
  /** Download and write to a file. Refuses to replace a file unless overwrite is true. */
  async downloadTo(id: string, target: string, query: T.GetEnvelopesByIdDownloadQuery & { overwrite?: boolean } = {}, opts?: RequestOptions): Promise<string> {
    const { overwrite, ...q } = query;
    return saveBytes(await this.download(id, q, opts), target, overwrite);
  }
  /** A signing page URL for a person with delivery "embedded", to show in an iframe on your origin. */
  async embeddedSigning(id: string, recipientId: string, body: T.PostEnvelopesByIdRecipientsByRecipientIdEmbeddedSigningBody, opts?: RequestOptions): Promise<T.PostEnvelopesByIdRecipientsByRecipientIdEmbeddedSigningResult> {
    return this.call({ method: "POST", path: `/v1/envelopes/${enc(id, "The envelope id")}/recipients/${enc(recipientId, "The recipient id")}/embedded-signing`, json: body }, opts);
  }
}

export class Recipients extends Resource {
  async add(envelopeId: string, body: T.PostEnvelopesByIdRecipientsBody, opts?: RequestOptions): Promise<T.PostEnvelopesByIdRecipientsResult> {
    return this.call({ method: "POST", path: `/v1/envelopes/${enc(envelopeId, "The envelope id")}/recipients`, json: body }, opts);
  }
  async update(envelopeId: string, recipientId: string, body: T.PatchEnvelopesByIdRecipientsByRecipientIdBody, opts?: RequestOptions): Promise<T.PatchEnvelopesByIdRecipientsByRecipientIdResult> {
    return this.call({ method: "PATCH", path: `/v1/envelopes/${enc(envelopeId, "The envelope id")}/recipients/${enc(recipientId, "The recipient id")}`, json: body }, opts);
  }
  async remove(envelopeId: string, recipientId: string, opts?: RequestOptions): Promise<T.DeleteEnvelopesByIdRecipientsByRecipientIdResult> {
    return this.call({ method: "DELETE", path: `/v1/envelopes/${enc(envelopeId, "The envelope id")}/recipients/${enc(recipientId, "The recipient id")}` }, opts);
  }
  /** Put someone else in a person's place on a sent envelope. */
  async replace(envelopeId: string, recipientId: string, body: T.PostEnvelopesByIdRecipientsByRecipientIdReplaceBody, opts?: RequestOptions): Promise<T.PostEnvelopesByIdRecipientsByRecipientIdReplaceResult> {
    return this.call({ method: "POST", path: `/v1/envelopes/${enc(envelopeId, "The envelope id")}/recipients/${enc(recipientId, "The recipient id")}/replace`, json: body }, opts);
  }
}

export class Templates extends Resource {
  /** Every template (yours and your team's), in one list. */
  async list(opts?: RequestOptions): Promise<T.GetTemplatesResult> {
    return this.call({ method: "GET", path: "/v1/templates" }, opts);
  }
  async get(id: string, opts?: RequestOptions): Promise<T.GetTemplatesByIdResult> {
    return this.call({ method: "GET", path: `/v1/templates/${enc(id, "The template id")}` }, opts);
  }
  /** Make a template from an envelope. */
  async create(body: T.PostTemplatesBody, opts?: RequestOptions): Promise<T.PostTemplatesResult> {
    return this.call({ method: "POST", path: "/v1/templates", json: body }, opts);
  }
  async send(id: string, body: T.PostTemplatesByIdSendBody, opts?: RequestOptions): Promise<T.PostTemplatesByIdSendResult> {
    return this.call({ method: "POST", path: `/v1/templates/${enc(id, "The template id")}/send`, json: body }, opts);
  }
  async bulkSend(id: string, body: T.PostTemplatesByIdBulkSendBody, opts?: RequestOptions): Promise<T.PostTemplatesByIdBulkSendResult> {
    return this.call({ method: "POST", path: `/v1/templates/${enc(id, "The template id")}/bulk-send`, json: body }, opts);
  }
  async createShareLink(id: string, body: T.PostTemplatesByIdShareLinksBody = {}, opts?: RequestOptions): Promise<T.PostTemplatesByIdShareLinksResult> {
    return this.call({ method: "POST", path: `/v1/templates/${enc(id, "The template id")}/share-links`, json: body }, opts);
  }
}

export class Events extends Resource {
  /** Events after a sequence number, oldest first (to catch up on missed webhook deliveries). */
  async list(query: T.GetEventsQuery = {}, opts?: RequestOptions): Promise<T.GetEventsResult> {
    try {
      return await this.call<T.GetEventsResult>({ method: "GET", path: "/v1/events", query }, opts);
    } catch (e) {
      // While the feed is not open for an account the API answers 404 (not_found or resource_missing; route_not_found
      // on an API without the feed). The path holds no id, so any of them means the feed is off. Say what it means.
      if (e instanceof APIError && e.status === 404 && (e.code === "not_found" || e.code === "resource_missing" || e.code === "route_not_found")) {
        const before = (e.body && typeof e.body === "object" ? (e.body as ErrorBody).error : undefined) ?? {};
        const body: ErrorBody = { error: { ...before, type: "invalid_request_error", code: "events_feed_off", message: EVENTS_FEED_OFF, param: null } };
        throw errorFor(404, body, e.headers, null);
      }
      throw e;
    }
  }
  /** Every event after a sequence number, across pages. Keep the last sequence you handled and start from it. */
  async *listAll(query: T.GetEventsQuery = {}, opts?: RequestOptions): AsyncGenerator<T.Event> {
    let after = query.after ?? 0;
    for (;;) {
      const page = await this.list({ ...query, after }, opts);
      for (const e of page.data) yield e;
      if (!page.has_more || page.next_after === after) return;
      after = page.next_after;
    }
  }
}

export class WebhookEndpoints extends Resource {
  /** Add an endpoint. The answer carries its secret, once: keep it. */
  async create(body: T.PostWebhookEndpointsBody, opts?: RequestOptions): Promise<T.PostWebhookEndpointsResult> {
    return this.call({ method: "POST", path: "/v1/webhook-endpoints", json: body }, opts);
  }
  async list(opts?: RequestOptions): Promise<T.GetWebhookEndpointsResult> {
    return this.call({ method: "GET", path: "/v1/webhook-endpoints" }, opts);
  }
  async get(id: string, opts?: RequestOptions): Promise<T.GetWebhookEndpointsByIdResult> {
    return this.call({ method: "GET", path: `/v1/webhook-endpoints/${enc(id, "The endpoint id")}` }, opts);
  }
  async update(id: string, body: T.PatchWebhookEndpointsByIdBody, opts?: RequestOptions): Promise<T.PatchWebhookEndpointsByIdResult> {
    return this.call({ method: "PATCH", path: `/v1/webhook-endpoints/${enc(id, "The endpoint id")}`, json: body }, opts);
  }
  async delete(id: string, opts?: RequestOptions): Promise<T.DeleteWebhookEndpointsByIdResult> {
    return this.call({ method: "DELETE", path: `/v1/webhook-endpoints/${enc(id, "The endpoint id")}` }, opts);
  }
  /** A new secret; the old one keeps signing too for overlap_hours (default 24). */
  async rollSecret(id: string, body: T.PostWebhookEndpointsByIdRollSecretBody = {}, opts?: RequestOptions): Promise<T.PostWebhookEndpointsByIdRollSecretResult> {
    return this.call({ method: "POST", path: `/v1/webhook-endpoints/${enc(id, "The endpoint id")}/roll-secret`, json: body }, opts);
  }
  /** Send a test.ping to this endpoint now, and get the delivery with your server's answer. */
  async test(id: string, opts?: RequestOptions): Promise<T.PostWebhookEndpointsByIdTestResult> {
    return this.call({ method: "POST", path: `/v1/webhook-endpoints/${enc(id, "The endpoint id")}/test` }, opts);
  }
  async deliveries(id: string, query: T.GetWebhookEndpointsByIdDeliveriesQuery = {}, opts?: RequestOptions): Promise<T.GetWebhookEndpointsByIdDeliveriesResult> {
    return this.call({ method: "GET", path: `/v1/webhook-endpoints/${enc(id, "The endpoint id")}/deliveries`, query }, opts);
  }
  async resendDelivery(deliveryId: string, opts?: RequestOptions): Promise<T.PostWebhookDeliveriesByIdResendResult> {
    return this.call({ method: "POST", path: `/v1/webhook-deliveries/${enc(deliveryId, "The delivery id")}/resend` }, opts);
  }
}

/** Calls that work with a test key only. */
export class TestMode extends Resource {
  /** Every mail that would have been sent, newest first. */
  async mail(query: T.GetTestMailQuery = {}, opts?: RequestOptions): Promise<T.GetTestMailResult> {
    return this.call({ method: "GET", path: "/v1/test/mail", query }, opts);
  }
  /** Move the clock forward for your test envelopes: reminders and expiry run at once. */
  async clock(body: T.PostTestClockBody, opts?: RequestOptions): Promise<T.PostTestClockResult> {
    return this.call({ method: "POST", path: "/v1/test/clock", json: body }, opts);
  }
  async deleteData(opts?: RequestOptions): Promise<T.DeleteTestDataResult> {
    return this.call({ method: "DELETE", path: "/v1/test/data" }, opts);
  }
}

export class Usage extends Resource {
  async get(opts?: RequestOptions): Promise<T.GetUsageResult> {
    return this.call({ method: "GET", path: "/v1/usage" }, opts);
  }
}

export class Team extends Resource {
  async get(opts?: RequestOptions): Promise<T.GetTeamResult> {
    return this.call({ method: "GET", path: "/v1/team" }, opts);
  }
  async activity(query: T.GetTeamActivityQuery = {}, opts?: RequestOptions): Promise<T.GetTeamActivityResult> {
    return this.call({ method: "GET", path: "/v1/team/activity", query }, opts);
  }
}

export class Contacts extends Resource {
  async list(query: T.GetContactsQuery = {}, opts?: RequestOptions): Promise<T.GetContactsResult> {
    return this.call({ method: "GET", path: "/v1/contacts", query }, opts);
  }
  async create(body: T.PostContactsBody, opts?: RequestOptions): Promise<T.PostContactsResult> {
    return this.call({ method: "POST", path: "/v1/contacts", json: body }, opts);
  }
  async delete(id: string, opts?: RequestOptions): Promise<T.DeleteContactsByIdResult> {
    return this.call({ method: "DELETE", path: `/v1/contacts/${enc(id, "The contact id")}` }, opts);
  }
}

/** Labels for your envelopes, private to your account or team (at most 100). Turned on per account. */
export class Labels extends Resource {
  async list(opts?: RequestOptions): Promise<T.GetLabelsResult> {
    return this.call({ method: "GET", path: "/v1/labels" }, opts);
  }
  async create(body: T.PostLabelsBody, opts?: RequestOptions): Promise<T.PostLabelsResult> {
    return this.call({ method: "POST", path: "/v1/labels", json: body }, opts);
  }
  async update(id: string, body: T.PatchLabelsByIdBody, opts?: RequestOptions): Promise<T.PatchLabelsByIdResult> {
    return this.call({ method: "PATCH", path: `/v1/labels/${enc(id, "The label id")}`, json: body }, opts);
  }
  /** Delete a label: it comes off every envelope; no envelope is deleted. */
  async delete(id: string, opts?: RequestOptions): Promise<T.DeleteLabelsByIdResult> {
    return this.call({ method: "DELETE", path: `/v1/labels/${enc(id, "The label id")}` }, opts);
  }
}

export class Brand extends Resource {
  async get(opts?: RequestOptions): Promise<T.GetBrandResult> {
    return this.call({ method: "GET", path: "/v1/brand" }, opts);
  }
}

/**
 * The ZuvoSign API client.
 *
 *   import { ZuvoSign } from "@zuvosign/sdk";
 *   const zuvo = new ZuvoSign(); // reads ZUVOSIGN_API_KEY
 *   const env = await zuvo.envelopes.create({ files: "offer.pdf", recipients: [...], send: true });
 */
export class ZuvoSign {
  readonly envelopes: Envelopes;
  readonly recipients: Recipients;
  readonly templates: Templates;
  readonly events: Events;
  readonly webhookEndpoints: WebhookEndpoints;
  readonly testMode: TestMode;
  readonly usage: Usage;
  readonly team: Team;
  readonly contacts: Contacts;
  readonly brand: Brand;
  readonly labels: Labels;
  private readonly http: Http;

  constructor(options: ClientOptions = {}) {
    this.http = new Http(options);
    this.envelopes = new Envelopes(this.http);
    this.recipients = new Recipients(this.http);
    this.templates = new Templates(this.http);
    this.events = new Events(this.http);
    this.webhookEndpoints = new WebhookEndpoints(this.http);
    this.testMode = new TestMode(this.http);
    this.usage = new Usage(this.http);
    this.team = new Team(this.http);
    this.contacts = new Contacts(this.http);
    this.brand = new Brand(this.http);
    this.labels = new Labels(this.http);
  }

  /** test or live, from the key. */
  get mode(): "test" | "live" {
    return this.http.key.startsWith("zs_live_") ? "live" : "test";
  }

  /** Status, headers and request id of the last answer. */
  get lastResponse(): RawResponse | null {
    return this.http.last;
  }

  /** Check a signed PDF or .p7m file, as the public Verify tool does. */
  async verify(file: FileInput, opts?: RequestOptions): Promise<T.PostVerifyResult> {
    const f = await prepareFile(file);
    return this.http.request({ method: "POST", path: "/v1/verify", form: multipart([f], undefined) }, opts);
  }

  /** Any route, for one added after this version of the SDK. */
  async request<R = unknown>(method: Spec["method"], path: string, args: { query?: Record<string, unknown>; body?: unknown; files?: FileInput | FileInput[] } = {}, opts?: RequestOptions): Promise<R> {
    if (args.files !== undefined) return prepareFiles(args.files).then((list) => this.http.request<R>({ method, path, query: args.query, form: multipart(list, args.body) }, opts));
    return this.http.request<R>({ method, path, query: args.query, json: args.body }, opts);
  }
}

import type { IDataObject } from 'n8n-workflow';

/** The longest a node run waits for a file to be checked. */
export const MAX_WAIT_SECONDS = 60;
/** Seconds between two status reads while waiting. Each read is billed as one retrieval. */
export const POLL_INTERVAL_SECONDS = 5;

/** The upload kinds a link can be narrowed to. */
export const UPLOAD_KINDS = ['image', 'document'] as const;

/** The largest file FoxNose accepts (50 MiB). A larger one is refused before it is sent. */
export const MAX_FILE_BYTES = 50 * 1024 * 1024;

/** FoxNose's own domain: the only place a grant may send a file. */
const UPLOAD_DOMAIN = 'foxnose.net';

/** The states of one file, and of a link that takes several. */
const FILE_STATES = ['processing', 'ready', 'pending_review', 'rejected'];
const BATCH_STATES = ['processing', 'done'];

/** What `_upload-signature` returns: one grant for one file. */
export interface UploadGrant {
	uploadId: string;
	origin: string;
	publicKey: string;
	authToken: string;
	store: string;
	metadata: Record<string, string>;
}

function nonEmptyString(value: unknown): value is string {
	return typeof value === 'string' && value.trim() !== '';
}

/**
 * Reads the grant FoxNose returned, or says why it cannot be used. The file is sent
 * only to an HTTPS origin on FoxNose's own domain, on the default port, and never
 * anywhere else.
 */
export function readUploadGrant(body: IDataObject): UploadGrant | string {
	const { upload_id: uploadId, uploadBaseUrl, publicKey, authToken } = body;
	if (!nonEmptyString(uploadId) || !nonEmptyString(publicKey) || !nonEmptyString(authToken)) {
		return 'FoxNose returned an upload grant this node cannot use';
	}
	if (!nonEmptyString(uploadBaseUrl)) return 'FoxNose did not say where to upload the file';
	let url: URL | undefined;
	try {
		url = new URL(uploadBaseUrl);
	} catch {
		url = undefined;
	}
	const host = url?.hostname.toLowerCase() ?? '';
	if (
		!url ||
		url.protocol !== 'https:' ||
		url.username !== '' ||
		url.password !== '' ||
		url.port !== '' ||
		(host !== UPLOAD_DOMAIN && !host.endsWith(`.${UPLOAD_DOMAIN}`))
	) {
		return 'FoxNose returned an upload address this node cannot use';
	}
	const metadata: Record<string, string> = {};
	if (body.metadata && typeof body.metadata === 'object' && !Array.isArray(body.metadata)) {
		for (const [key, value] of Object.entries(body.metadata as IDataObject)) {
			if (typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(key)) metadata[key] = value;
		}
	}
	return {
		uploadId,
		origin: `${url.origin}${url.pathname.replace(/\/+$/, '')}`,
		publicKey,
		authToken,
		store: nonEmptyString(body.store) ? body.store : 'auto',
		metadata,
	};
}

/** A file name that is safe inside a multipart header. */
export function safeFileName(name: unknown): string {
	const cleaned = (typeof name === 'string' ? name : '')
		.replace(/[\r\n"\\]/g, '_')
		.replace(/[^\x20-\x7e]/g, '_')
		.trim();
	return cleaned === '' ? 'file' : cleaned.slice(0, 255);
}

/** A MIME type that is safe inside a multipart header. */
export function safeMimeType(type: unknown): string {
	return typeof type === 'string' && /^[\w.+-]+\/[\w.+-]+$/.test(type)
		? type
		: 'application/octet-stream';
}

/** The `multipart/form-data` body of one upload with the grant's fields. */
export function buildUploadBody(
	grant: UploadGrant,
	file: { name: string; mimeType: string; data: Buffer },
	boundary: string,
): Buffer {
	const fields: Array<[string, string]> = [
		['UPLOADCARE_PUB_KEY', grant.publicKey],
		['UPLOADCARE_STORE', grant.store],
		...Object.entries(grant.metadata).map(([key, value]): [string, string] => [
			`metadata[${key}]`,
			value,
		]),
	];
	const parts: Buffer[] = fields.map(([name, value]) =>
		Buffer.from(
			`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
			'utf8',
		),
	);
	parts.push(
		Buffer.from(
			`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${safeFileName(
				file.name,
			)}"\r\nContent-Type: ${safeMimeType(file.mimeType)}\r\n\r\n`,
			'utf8',
		),
		file.data,
		Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'),
	);
	return Buffer.concat(parts);
}

/** The message of an upload the storage service refused, from its JSON error. */
export function uploadErrorText(body: unknown): string | undefined {
	let parsed = body;
	if (typeof body === 'string') {
		try {
			parsed = JSON.parse(body);
		} catch {
			return body.trim().slice(0, 300) || undefined;
		}
	}
	if (parsed && typeof parsed === 'object') {
		const error = (parsed as IDataObject).error;
		if (error && typeof error === 'object' && typeof (error as IDataObject).content === 'string') {
			return (error as IDataObject).content as string;
		}
		if (typeof error === 'string') return error;
	}
	return undefined;
}

/** The id of the stored file in a successful upload response. */
export function uploadedFileId(body: unknown): string | undefined {
	let parsed = body;
	if (typeof body === 'string') {
		try {
			parsed = JSON.parse(body);
		} catch {
			return undefined;
		}
	}
	const file = parsed && typeof parsed === 'object' ? (parsed as IDataObject).file : undefined;
	return typeof file === 'string' ? file : undefined;
}

/** Whether a status read has a `state` this node can act on. */
export function hasState(status: IDataObject): boolean {
	return typeof status.state === 'string' && status.state !== '';
}

/**
 * Whether an upload status is final: one file is `ready`, `pending_review` or
 * `rejected`, a link for several files is `done`. A state this node does not know
 * yet is not polled again either: it is returned as FoxNose sent it.
 */
export function isSettled(status: IDataObject): boolean {
	if (!hasState(status)) return false;
	const state = status.state as string;
	if (FILE_STATES.includes(state) || BATCH_STATES.includes(state)) return state !== 'processing';
	return true;
}

/**
 * The link's kinds from the option, without repeats, or a reason they are refused.
 * An unknown kind is refused rather than dropped, so a typo never widens a link.
 */
export function linkKinds(value: unknown): string[] | string {
	if (value === undefined || value === null || value === '') return [];
	const list = typeof value === 'string' ? value.split(',').map((kind) => kind.trim()) : value;
	if (!Array.isArray(list)) return 'Allowed File Kinds must be a list of kinds';
	const kinds: string[] = [];
	for (const kind of list) {
		if (typeof kind !== 'string' || !(UPLOAD_KINDS as readonly string[]).includes(kind)) {
			return `Allowed File Kinds can only be ${UPLOAD_KINDS.join(' or ')}, not "${String(kind)}"`;
		}
		if (!kinds.includes(kind)) kinds.push(kind);
	}
	return kinds;
}

/** Seconds to wait, from the option: 0 to {@link MAX_WAIT_SECONDS}. */
export function waitSeconds(value: unknown): number {
	// an expression can hand the number over as text
	const seconds = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
	if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return 0;
	return Math.min(Math.floor(seconds), MAX_WAIT_SECONDS);
}

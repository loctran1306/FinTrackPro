import { timingSafeEqual } from 'node:crypto';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type, x-api-key',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const encoder = new TextEncoder();

async function readBody(req: Request): Promise<unknown> {
  const reader = req.body?.getReader();
  if (!reader) throw new SyntaxError();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let body = '';
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > 32768) {
      await reader.cancel();
      throw new RangeError();
    }
    body += decoder.decode(value, { stream: true });
  }
  return JSON.parse(body + decoder.decode());
}

function words(text: string): string {
  return text.normalize('NFKD')
    .replace(/[\p{M}\p{Cf}]/gu, '').replace(/[đĐ]/g, 'd').toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ').trim();
}

function containsSecret(text: string): boolean {
  return /otp|\bo t p\b|\b(?:pin|cvv2?|cvc2?|password|passcode|mat khau|ma (?:xac (?:thuc|nhan)|bao mat|dang nhap|mot lan|kich hoat)|verification code|security code|one time)\b/
    .test(words(text));
}

// Bank status can occur after the balance. A transfer memo is not a status.
function notificationKind(text: string) {
  if (
    /\b(?:khong thanh cong|that bai|tu choi|bi huy|da huy|khong du so du|so du khong du|failed|declined|denied|rejected|cancelled|canceled|unsuccessful|insufficient funds)\b/
      .test(text)
  ) {
    return 'failed';
  }
  if (
    /\b(?:(?:dang|cho) (?:duoc )?xu ly|cho xac nhan|cho phe duyet|cho thanh toan|tam giu|pending|processing(?! fee\b)|in progress|awaiting confirmation)\b/
      .test(text)
  ) {
    return 'pending';
  }
  if (
    /\b(?:rut (?:tien (?:mat )?)?(?:tai |qua |tu )?(?:may )?atm|atm (?:cash )?withdrawal|cash withdrawal (?:at |from )?atm)\b/
      .test(text) &&
    !/\b(?:phi (?:giao dich )?rut|withdrawal fee|atm fee)\b/.test(text)
  ) {
    return 'withdrawal';
  }
  return 'other';
}

// undefined = no VND movement, null = ambiguous and requires manual input.
function debitVnd(beforeBalance: string): string | null | undefined {
  const labelled = beforeBalance.match(
    /(?:giao\s*d[ịi]ch|\bgd|s[ốo]\s*ti[ềe]n|thanh\s*to[áa]n|chuy[ểe]n\s*(?:kho[ảa]n|ti[ềe]n|th[àa]nh\s*c[ôo]ng)?|tr[ừu]|-)[\s:]*-?\s*([\d,.]+)\s*(?:VND|đ|d)(?![\p{L}\p{N}_])/iu,
  );
  const amounts = [...beforeBalance.matchAll(
    /(?<![\d.,])([\d,.]+)\s*(?:VND|đ|d)(?![\p{L}\p{N}_])/giu,
  )];
  if (!amounts.length) return undefined;
  if (amounts.length !== 1) return null;
  const token = labelled?.[1] ?? amounts[0][1];
  if (
    !labelled && /(?:\d\s+|\+|(?:tk|the|thẻ|card|tài khoản)\s*[:#]?\s*)$/iu
      .test(beforeBalance.slice(0, amounts[0].index))
  ) {
    return null;
  }
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+|\d{1,3}(?:\.\d{3})+)$/.test(token)) {
    return null;
  }
  const digits = token.replace(/[,.]/g, '').replace(/^0+/, '');
  if (!digits || digits.length > 15) return null;
  return digits;
}

async function sha256Hex(value: string) {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    encoder.encode(value),
  );
  return Array.from(
    new Uint8Array(digest),
    (b) => b.toString(16).padStart(2, '0'),
  ).join('');
}

type BankName = 'MBBank' | 'Sacombank' | 'Techcombank' | 'Shinhan' | null;

function extractNote(
  bank: BankName,
  message: string,
): string | null {
  let raw: string | undefined;
  if (bank === 'MBBank') {
    raw =
      message.match(/\b(?:ND|N[ộo]i dung)\s*:\s*([^|\r\n]+)/iu)?.[1] ??
      message.match(
        /N[ộo]i dung\s*giao\s*d[ịi]ch\s*:\s*(?:Giao\s*d[ịi]ch\s*chi\s*ti[êe]u\s*t[ạa]i\s*)?([^|\r\n]+)/iu,
      )?.[1];
  } else if (bank === 'Sacombank') {
    raw = message.match(
      /\bt[ạa]i\s+(.+?)(?=\s*(?:\.{2,}|M[ãa]\s*giao\s*d[ịi]ch|H[ạa]n\s*m[ứu]c|[\r\n|]|$))/iu,
    )?.[1];
  } else if (bank === 'Techcombank') {
    const lines = message.split(/[\r\n]+/).map((line) => line.trim()).filter(Boolean);
    const balanceIdx = lines.findIndex((line) => /\bs[ốo]\s*d[ưu](?![\p{L}\p{N}_])/iu.test(line));
    const desc = balanceIdx >= 0 ? lines.slice(balanceIdx + 1).join(' ') : '';
    raw = desc.replace(/\.?\s*M[ãa]\s*tham\s*chi[ếe]u\b.*$/iu, '');
  } else if (bank === 'Shinhan') {
    raw = message.match(
      /c[ửu]a\s*h[àa]ng\s*:\s*(.+?)(?=\s*(?:H[ạa]n\s*m[ứu]c|[\r\n|]|$))/iu,
    )?.[1];
  }
  const cleaned = raw
    ?.replace(/\b\d{8,}\b/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  return cleaned || null;
}

function formatRawMessage(
  bank: BankName,
  message: string,
): string {
  if (bank === 'MBBank') {
    return message
      .replace(
        /(\bSD\s*:\s*)[+\-]?[\d,.]+\s*(?:VND|VNĐ|đ|d)?/giu,
        '$1xxxVND',
      )
      .replace(
        /(h[ạa]n\s*m[ứu]c\s*c[òo]n\s*l[ạa]i\s*:\s*)[+\-]?[\d,.]+\s*(?:VND|VNĐ|đ|d)?/giu,
        '$1xxx VND',
      );
  }
  if (bank === 'Sacombank') {
    return message.replace(
      /(h[ạa]n\s*m[ứu]c\s*kh[ảa]\s*d[ụu]ng\s*:\s*)[+\-]?[\d,.]+\s*(?:VND|VNĐ|đ|d)?/giu,
      '$1xxx VND',
    );
  }
  if (bank === 'Shinhan') {
    return message.replace(
      /(h[ạa]n\s*m[ứu]c\s*t[íi]n\s*d[ụu]ng\s*c[òo]n\s*l[ạa]i\s*:\s*)[+\-]?[\d,.]+\s*(?:VND|VNĐ|đ|d)?/giu,
      '$1xxx VND',
    );
  }
  if (bank !== 'Techcombank') return message;
  return message
    .replace(
      /(t[àa]i\s*kho[ảa]n\s*:?\s*)(\d{4})\d*(\d{4})/giu,
      '$1$2xxx$3',
    )
    .replace(
      /(s[ốo]\s*d[ưu]\s*:\s*)(?:VND\s*)?[\d,.]+(?:\s*(?:VND|VNĐ|đ|d))?/giu,
      '$1xxx VNĐ',
    );
}

export interface BankSuggestion {
  user_id: string;
  webhook_credential_id?: string;
  sender_app: BankName;
  raw_message: string;
  parsed_amount: string | null;
  parsed_type: 'expense' | 'transfer';
  note: string;
  status: 'pending';
  metadata: {
    original_amount_vnd: number | null;
    notification_hash: string;
    dated_mb: boolean;
  };
}

interface WebhookConfig {
  owner?: string;
  secret?: string;
  consume?: (hash: string) => Promise<
    { user_id: string; credential_id: string } | { limited: true } | null
  >;
}

export async function handleWebhook(
  req: Request,
  config: WebhookConfig,
  save: (
    suggestion: BankSuggestion,
    category: string | null,
  ) => Promise<{ id: string; status: string } | null>,
): Promise<Response> {
  const respond = (body: object, status = 200) =>
    Response.json(body, { status, headers: corsHeaders });
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }
  if (req.method !== 'POST') {
    return respond({ error: 'Method not allowed' }, 405);
  }

  const key = req.headers.get('x-api-key') ?? '';
  const unauthorized = () =>
    respond({ error: 'Unauthorized: Invalid x-api-key' }, 401);
  let owner: string;
  let credentialId: string | undefined;
  if (key.startsWith('ftp_wh_')) {
    // Never fall back to the legacy shared secret on failed credential lookup.
    if (!config.consume || !/^ftp_wh_[a-f0-9]{64}$/.test(key)) {
      return unauthorized();
    }
    try {
      const result = await config.consume(await sha256Hex(key));
      if (!result) return unauthorized();
      if ('limited' in result) {
        return respond({ error: 'Rate limit exceeded' }, 429);
      }
      if (!uuid.test(result.user_id) || !uuid.test(result.credential_id)) {
        return respond({ error: 'Webhook unavailable' }, 503);
      }
      owner = result.user_id.toLowerCase();
      credentialId = result.credential_id;
    } catch {
      return respond({ error: 'Webhook unavailable' }, 503);
    }
  } else {
    // Optional one-owner compatibility for an existing Shortcut.
    if (!config.owner || !uuid.test(config.owner) || !config.secret?.trim()) {
      return config.consume
        ? unauthorized()
        : respond({ error: 'Webhook unavailable' }, 503);
    }
    const provided = encoder.encode(key);
    const expected = encoder.encode(config.secret);
    if (
      provided.byteLength !== expected.byteLength ||
      !timingSafeEqual(provided, expected)
    ) {
      return unauthorized();
    }
    owner = config.owner.toLowerCase();
  }

  let body: unknown;
  try {
    body = await readBody(req);
  } catch (error) {
    return respond(
      { error: 'Invalid request' },
      error instanceof RangeError ? 413 : 400,
    );
  }
  if (!body || typeof body !== 'object') {
    return respond({ error: 'Invalid request' }, 400);
  }
  const { raw_message, user_id, sender_app, title } = body as Record<
    string,
    unknown
  >;
  if (
    typeof raw_message !== 'string' || !raw_message.trim() ||
    ((!credentialId || user_id !== undefined) &&
      (typeof user_id !== 'string' || !uuid.test(user_id))) ||
    (sender_app != null &&
      (typeof sender_app !== 'string' || sender_app.length > 128)) ||
    (title != null && (typeof title !== 'string' || title.length > 256))
  ) {
    return respond({ error: 'Invalid request' }, 400);
  }
  if (typeof user_id === 'string' && user_id.toLowerCase() !== owner) {
    return respond({ error: 'Forbidden' }, 403);
  }
  if (Array.from(raw_message).length > 4096) {
    return respond({ error: 'Message too long' }, 413);
  }

  const message = raw_message.normalize('NFC');
  const sender = typeof sender_app === 'string' ? sender_app.trim() : '';
  const ignored = (reason: string) => {
    console.log('webhook_ignored', { reason });
    return respond({ success: true, ignored: true, message: reason });
  };
  if (containsSecret([title, sender, message].join(' '))) {
    return ignored('Bỏ qua thông báo bảo mật');
  }

  // Keep a separate bank status sentence following free-form transfer text.
  const fields = message.replace(
    /\b(?:ND|N[ộo]i dung)\s*:[^|\r\n]*?(?=[|\r\n]|$|[.!;]\s*(?:giao d[ịi]ch|gd\b|tr[ạa]ng th[áa]i|transaction\b))/giu,
    ' ',
  );
  const kind = notificationKind(words([title, fields].join(' ')));
  if (kind === 'failed') return ignored('Giao dịch không thành công');
  if (kind === 'pending') {
    // A pending bank operation must not create an approvable inbox entry
    // or reserve the deduplication key for the later settlement notice.
    return respond({
      success: true,
      pending: true,
      code: 'BANK_PENDING',
      message: 'Chờ ngân hàng thông báo giao dịch thành công',
    });
  }

  const source = sender || message;
  const isMbVisa = /\bMB\s*VISA\b/i.test([sender, title, message].filter(Boolean).join(' '));
  const isTcbFormat =
    !isMbVisa &&
    (/s[ốo]\s*ti[ềe]n\s*gd\s*[:=]\s*[\+\-–−]\s*[\d,.]+/iu.test(message) ||
      /(?:^|[\r\n|])\s*[\+\-–−]\s*VND\s*[\d,.]+/iu.test(message));
  const isShinhan =
    /shinhan|\bsol\s*vietnam\b/i.test(
      [sender, title, message].filter(Boolean).join(' '),
    ) ||
    /giao\s*d[ịi]ch\s*[đd][ưu][ợo]c\s*ch[ấa]p\s*nh[ậa]n[\s\S]*s[ốo]\s*ti[ềe]n\s*:\s*[\d,.]+[\s\S]*c[ửu]a\s*h[àa]ng\s*:/iu
      .test(message);
  const bank: BankName = isMbVisa
    ? 'MBBank'
    : isShinhan
    ? 'Shinhan'
    : isTcbFormat || /techcombank|\btcb\b/i.test([sender, title, message].filter(Boolean).join(' '))
    ? 'Techcombank'
    : /sacombank/i.test(source)
    ? 'Sacombank'
    : /mb\s*bank/i.test(source) || (!sender && message.includes('|GD:'))
    ? 'MBBank'
    : null;
  // Inspect the exact same segment for direction and amount. "SD THE" is
  // a card operation, while "SD:+..." starts the balance section.
  const promotion =
    /\b(?:uu dai|khuyen mai|giam gia|voucher|promotion|special offer)\b/;
  const segments = fields.split(/[|\r\n]+/);
  const promoIndex = segments.findIndex((part) => promotion.test(words(part)));
  const beforePromo =
    (promoIndex < 0 ? segments : segments.slice(0, promoIndex)).join('|');
  const movement = beforePromo
    .replace(
      /bi[ếe]n\s+[đd][ộo]ng\s+s[ốo]\s+d[ưu]\s*[:=]?\s*(?=[+-]\s*\d)/giu,
      'GD:',
    )
    .replace(
      /bi[ếe]n\s+[đd][ộo]ng\s+s[ốo]\s+d[ưu]/giu,
      ' ',
    )
    .split(
      /(?:\bSD\b(?=\s*[:=+\d-])|s[ốo]\s*d[ưu]|h[ạa]n\s*m[ứu]c|\bbalance\b)/iu,
      1,
    )[0];
  // A distinct promo footer cannot cancel a preceding explicit debit.
  if (
    promotion.test(words(String(title ?? ''))) ||
    (promoIndex >= 0 &&
      !/-\s*[\d,.]+\s*(?:VND|đ|d)(?![\p{L}\p{N}_])/iu.test(movement))
  ) {
    return ignored('Bỏ qua thông báo khuyến mãi');
  }
  const tcbAmountMatch = bank === 'Techcombank'
    ? (movement.match(/s[ốo]\s*ti[ềe]n\s*gd\s*[:=]\s*([\+\-–−])\s*([\d,.]+)(?:\s*(?:VND|đ|d))?(?![\p{L}\p{N}_])/iu) ??
        movement.match(/(?:^|[\r\n|])\s*([\+\-–−])\s*VND\s*([\d,.]+)(?![\p{L}\p{N}_])/iu))
    : null;
  const credit =
    /\b(?:nhan tien|chuyen tien den|hoan tien|tien vao|bao co|ghi co|credit notification|money received)\b/
      .test(words([title, movement].join(' '))) ||
    /\+\s*[\d,.]+\s*(?:VND|đ|d)(?![\p{L}\p{N}_])/iu.test(movement) ||
    tcbAmountMatch?.[1] === '+';
  if (credit) return ignored('Bỏ qua giao dịch nhận tiền (income)');

  const shinhanAmountMatch = bank === 'Shinhan'
    ? movement.match(/s[ốo]\s*ti[ềe]n\s*:\s*([\d,.]+)(?:\s*(?:VND|VNĐ|đ|d))?(?![\p{L}\p{N}_])/iu)
    : null;
  let vnd: string | null | undefined;
  if (tcbAmountMatch) {
    const token = tcbAmountMatch[2];
    const digits = /^(?:\d+|\d{1,3}(?:,\d{3})+|\d{1,3}(?:\.\d{3})+)$/.test(token)
      ? token.replace(/[,.]/g, '').replace(/^0+/, '')
      : '';
    vnd = digits && digits.length <= 15 ? digits : null;
  } else if (shinhanAmountMatch) {
    const token = shinhanAmountMatch[1];
    const digits = /^(?:\d+|\d{1,3}(?:,\d{3})+|\d{1,3}(?:\.\d{3})+)$/.test(token)
      ? token.replace(/[,.]/g, '').replace(/^0+/, '')
      : '';
    vnd = digits && digits.length <= 15 ? digits : null;
  } else {
    vnd = debitVnd(movement);
  }
  if (vnd === undefined) return ignored('Không xác định được số tiền VND');
  // NUMERIC in the app represents thousands. Construct the decimal without rounding.
  const amount = vnd
    ? (vnd.slice(0, -3) || '0') + '.' +
      vnd.slice(-3).padStart(3, '0')
    : null;
  const withdrawal = kind === 'withdrawal';
  const plx = (bank === 'Sacombank' || bank === 'Shinhan') && /PLX/i.test(message);
  const category = withdrawal
    ? null
    : bank === 'MBBank' || bank === 'Techcombank'
    ? 'Ăn uống'
    : plx
    ? 'Phương tiện'
    : 'Cá nhân';
  // Extract the bank memo/merchant for readability while keeping account numbers,
  // balances and long digit sequences out of storage.
  const safeLabel = withdrawal
    ? 'Rút tiền ATM'
    : plx
    ? 'PLX'
    : bank
    ? 'Chi tiêu ' + bank
    : 'Giao dịch chi tiêu';
  const extracted = withdrawal ? null : extractNote(bank, message);
  const note = extracted || safeLabel;
  try {
    const saved = await save({
      user_id: owner,
      ...(credentialId ? { webhook_credential_id: credentialId } : {}),
      sender_app: bank,
      raw_message: formatRawMessage(bank, message),
      parsed_amount: amount,
      parsed_type: withdrawal ? 'transfer' : 'expense',
      note,
      status: 'pending',
      metadata: {
        original_amount_vnd: vnd ? Number(vnd) : null,
        notification_hash: await sha256Hex(owner + '\n' + message),
        dated_mb: bank === 'MBBank' &&
          /\|GD:[^|]+\d{2}\/\d{2}\/(?:\d{4}|\d{2})[ \t]+\d{2}:\d{2}(?::\d{2})?\s*\|SD:/
            .test(message),
      },
    }, category);
    return saved
      ? (console.log('webhook_saved', { bank, parsed_type: withdrawal ? 'transfer' : 'expense' }),
        respond({ success: true, data: { id: saved.id, status: saved.status } }))
      : (console.log('webhook_duplicate', { bank }),
        respond({
          success: true,
          duplicate: true,
          message: 'Thông báo đã được ghi nhận',
        }));
  } catch {
    return respond({ error: 'Unable to save notification' }, 503);
  }
}

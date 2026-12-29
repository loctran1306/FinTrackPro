import { type BankSuggestion, handleWebhook } from './handler.ts';

const owner = '10000000-0000-4000-8000-000000000001';
const config = { owner, secret: 'fixture-only' };
const request = (raw_message: string, extra: object = {}) =>
  new Request('https://example.invalid', {
    method: 'POST',
    headers: { 'x-api-key': config.secret },
    body: JSON.stringify({ user_id: owner, raw_message, ...extra }),
  });

function equal(actual: unknown, expected: unknown) {
  if (actual !== expected) {
    throw new Error(`Expected ${expected}, got ${actual}`);
  }
}

Deno.test('authentication, owner binding and length checks happen before persistence', async () => {
  let calls = 0;
  const save = () => {
    calls++;
    return Promise.resolve(null);
  };
  const input = 'GD: -500 VND';
  equal((await handleWebhook(request(input), {}, save)).status, 503);
  equal(
    (await handleWebhook(
      request(input),
      { ...config, secret: 'different' },
      save,
    )).status,
    401,
  );
  equal(
    (await handleWebhook(
      request(input, { user_id: owner.slice(0, -1) + '2' }),
      config,
      save,
    )).status,
    403,
  );
  equal(
    (await handleWebhook(request('x'.repeat(4097)), config, save)).status,
    413,
  );
  equal(
    (await handleWebhook(request('x'.repeat(33000)), config, save)).status,
    413,
  );
  equal(
    (await handleWebhook(request(input, { sender_app: 10 }), config, save))
      .status,
    400,
  );
  equal(calls, 0);
});

Deno.test('sensitive, income and balance-only alerts are ignored', async () => {
  let calls = 0;
  for (
    const raw of [
      'Mã xác thực 000000 cho giao dịch 1.500 VND',
      'Mã OTP: 000000 thanh toán 100,000 VND',
      'SmartOTP 000000 GD:-500 VND',
      'Ma bao mat 0000 GD:-500 VND',
      'PIN 0000 GD:-500 VND',
      'CVV 000 GD:-500 VND',
      'GD:+5.000 VND',
      'Hoàn tiền 5.000 VND',
      'Số dư: 1,000 VND',
      'SD: 1,000 VND',
      'GD:-10.25 USD SD: 5,000 VND',
    ]
  ) {
    const res = await handleWebhook(request(raw), config, () => {
      calls++;
      return Promise.resolve(null);
    });
    equal((await res.json()).ignored, true);
  }
  equal(calls, 0);
});

Deno.test('decimal thousands and safe summaries preserve the original VND amount', async () => {
  for (
    const [token, expected] of [
      ['1', '0.001'],
      ['500', '0.500'],
      ['999', '0.999'],
      ['1000', '1.000'],
      ['1.500', '1.500'],
      ['100,000', '100.000'],
      ['100000', '100.000'],
      ['100.000', '100.000'],
    ]
  ) {
    const rows: BankSuggestion[] = [];
    const message = 'TK 1111222233334444|GD:-' + token +
      ' VND 01/01/2026 10:12|SD:9.000 VND|ND:PRIVATE';
    const res = await handleWebhook(request(message), config, (row) => {
      rows.push(row);
      return Promise.resolve({ id: 'fixture', status: 'pending' });
    });
    equal(rows.length, 1);
    equal(rows[0].parsed_amount, expected);
    equal(rows[0].metadata.dated_mb, true);
    equal(rows[0].metadata.notification_hash.length, 64);
    equal(rows[0].sender_app, 'MBBank');
    equal(rows[0].note, 'PRIVATE');
    equal(rows[0].raw_message, message.replace('SD:9.000 VND', 'SD:xxxVND'));
  }
});

Deno.test('NFC retries match, different descriptions do not collapse to the same summary key', async () => {
  const hashes: string[] = [];
  for (const label of ['Café', 'Cafe\u0301', 'Khác']) {
    const res = await handleWebhook(
      request('Thẻ ***0000 giao dịch 500 VND tại PLX ' + label, {
        sender_app: 'Sacombank',
      }),
      config,
      (row, category) => {
        equal(category, 'Phương tiện');
        hashes.push(row.metadata.notification_hash);
        return Promise.resolve(null);
      },
    );
    equal((await res.json()).duplicate, true);
  }
  equal(hashes[0], hashes[1]);
  equal(hashes[1] !== hashes[2], true);
});

Deno.test('database failures do not echo sensitive information', async () => {
  const res = await handleWebhook(request('GD: -500 VND'), config, () => {
    throw new Error('sensitive exception');
  });
  equal(res.status, 503);
  equal((await res.text()).includes('sensitive'), false);
});

Deno.test('ambiguous amounts require manual input and never copy account digits', async () => {
  for (
    const raw of [
      'GD:-10.25 VND',
      'GD:-2,000.000 VND',
      'GD:-5 000 VND',
      'GD:-500 VND + phí 100 VND',
      'TK 111122223333 VND',
    ]
  ) {
    const rows: BankSuggestion[] = [];
    await handleWebhook(request(raw), config, (row) => {
      rows.push(row);
      return Promise.resolve({ id: 'fixture', status: 'pending' });
    });
    equal(rows.length, 1);
    equal(rows[0].parsed_amount, null);
    equal(rows[0].metadata.original_amount_vnd, null);
    equal(rows[0].raw_message, raw);
  }
});

async function notify(raw: string, title?: string) {
  const writes: { row: BankSuggestion; category: string | null }[] = [];
  const response = await handleWebhook(
    request(raw, { sender_app: 'MBBank', title }),
    config,
    (row, category) => {
      writes.push({ row, category });
      return Promise.resolve({ id: 'fixture', status: row.status });
    },
  );
  equal(response.status, 200);
  return { result: await response.json(), writes };
}

Deno.test('failed or declined payments in the body or title never reach the inbox', async () => {
  for (
    const [body, title] of [
      ['Giao dịch 150.000 VND không thành công'],
      ['Giao dịch 150.000 VND bị từ chối'],
      ['Giao dich 150.000 VND that bai'],
      ['Payment declined: 150,000 VND'],
      [
        'GD:-150.000 VND|SD:300 VND',
        'Giao dịch không thành công'.normalize('NFD'),
      ],
      ['GD:-150.000 VND|SD:300 VND|Trạng thái: thất bại'],
      ['Thanh toán 150.000 VND', 'Transaction failed'],
      ['GD:-150.000 VND', 'Giao dịch đã bị hủy'],
    ]
  ) {
    const { writes, result } = await notify(body, title);
    equal(writes.length, 0);
    equal(result.ignored, true);
  }
});

Deno.test('promotions with prices do not create expenses', async () => {
  for (
    const [body, title] of [
      ['Ưu đãi giảm 100.000 VND cho chủ thẻ'],
      ['Khuyen mai khi thanh toan 100.000 VND'],
      ['Nhận ngay 100.000 VND', 'Ưu đãi dành riêng cho bạn'],
      ['Get 100,000 VND off', 'Special offer'],
    ]
  ) {
    const { writes, result } = await notify(body, title);
    equal(writes.length, 0);
    equal(result.ignored, true);
  }
});

Deno.test('a pending notice cannot be posted or suppress the later settled debit', async () => {
  const body = 'GD:-150.000 VND';
  for (
    const [text, title] of [
      ['Giao dịch 150.000 VND đang xử lý'],
      ['Giao dịch 150.000 VND đang được xử lý'],
      ['Giao dich 150.000 VND cho xu ly'],
      [body, 'Pending transaction'],
      [body, 'Đang chờ xác nhận'],
    ]
  ) {
    const { writes, result } = await notify(text, title);
    equal(writes.length, 0);
    equal(result.pending, true);
    equal(result.code, 'BANK_PENDING');
  }
  const settled = await notify(body, 'Giao dịch thành công');
  equal(settled.writes.length, 1);
  equal(settled.writes[0].row.parsed_amount, '150.000');
});

Deno.test('the credit sign belongs to the movement, not the balance', async () => {
  for (
    const body of [
      'GD:-150.000 VND | SD:+2.000.000 VND',
      'GD:-150,000 VND Số dư khả dụng: +2,000,000 VND',
      'GD:-150000 VND SD +2000000 VND',
      'GD:-150.000 VND Hạn mức còn lại: +2.000.000 VND',
      'GD:-150.000 VND | ND: Ưu đãi tại ATM',
      'MB VISA: SD THE [484804....2354] giao dịch 150.000 VND tại DEMO',
    ]
  ) {
    const { writes } = await notify(body);
    equal(writes.length, 1);
    equal(writes[0].row.parsed_type, 'expense');
    equal(writes[0].row.parsed_amount, '150.000');
    equal(writes[0].row.metadata.original_amount_vnd, 150000);
  }
  for (
    const body of [
      'GD:+150.000 VND | SD:-2.000.000 VND',
      'SD +2.000.000 VND',
      'SD -500 VND',
    ]
  ) {
    equal((await notify(body)).writes.length, 0);
  }
});

Deno.test('ATM withdrawal suggests a manual transfer without a spending category', async () => {
  for (
    const [body, title] of [
      ['Rút ATM 1.000.000 VND'],
      ['Rút tiền ATM 1.000.000 VND'],
      ['Rut tien mat tai ATM 1,000,000 VND'],
      ['GD:-1000000 VND | SD:+500 VND', 'Rút tiền tại ATM'],
      ['ATM cash withdrawal 1,000,000 VND'],
    ]
  ) {
    const { writes } = await notify(body, title);
    equal(writes.length, 1);
    equal(writes[0].row.parsed_type, 'transfer');
    equal(writes[0].row.status, 'pending');
    equal(writes[0].row.parsed_amount, '1000.000');
    equal(writes[0].category, null);
  }
  equal(
    (await notify('Rút tiền ATM 1.000.000 VND bị từ chối')).writes.length,
    0,
  );
  equal(
    (await notify('Phí rút tiền ATM 1.000 VND')).writes[0].row.parsed_type,
    'expense',
  );
  equal(
    (await notify('GD:-500 VND | ND: Rút tiền ATM')).writes[0].row.parsed_type,
    'expense',
  );
});

const personalKey = 'ftp_wh_' + 'a'.repeat(64);
const credential = '30000000-0000-4000-8000-000000000002';
const otherOwner = '10000000-0000-4000-8000-000000000002';
const personalRequest = (extra: object = {}, key = personalKey) =>
  new Request('https://example.invalid', {
    method: 'POST',
    headers: { 'x-api-key': key },
    body: JSON.stringify({ raw_message: 'GD:-150000 VND', ...extra }),
  });

Deno.test('per-device key resolves the owner without user_id and persists only a credential reference', async () => {
  const writes: BankSuggestion[] = [];
  const consume = async (hash: string) => {
    const bytes = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(personalKey),
    );
    equal(
      hash,
      Array.from(new Uint8Array(bytes), (n) => n.toString(16).padStart(2, '0'))
        .join(''),
    );
    return { user_id: otherOwner, credential_id: credential };
  };
  const save = (row: BankSuggestion) => {
    writes.push(row);
    return Promise.resolve({ id: 'fixture', status: row.status });
  };
  const res = await handleWebhook(
    personalRequest({ webhook_credential_id: owner }),
    { consume },
    save,
  );
  equal(res.status, 200);
  equal(writes[0].user_id, otherOwner);
  equal(writes[0].webhook_credential_id, credential);
  equal(JSON.stringify(writes).includes(personalKey), false);
  equal((await res.text()).includes(personalKey), false);
  equal(
    (await handleWebhook(personalRequest({ user_id: otherOwner }), {
      ...config,
      consume,
    }, save)).status,
    200,
  );
  equal(
    (await handleWebhook(personalRequest({ user_id: owner }), {
      ...config,
      consume,
    }, save)).status,
    403,
  );
  equal(
    (await handleWebhook(personalRequest({ user_id: null }), { consume }, save))
      .status,
    400,
  );
  equal(writes.length, 2);
});

Deno.test('revoked, malformed and rate-limited keys fail closed even with legacy mode', async () => {
  let calls = 0;
  const save = () => {
    calls++;
    return Promise.resolve(null);
  };
  const legacy = { owner, secret: personalKey };
  const consume = () => Promise.resolve(null);
  equal(
    (await handleWebhook(personalRequest({ user_id: owner }), {
      ...legacy,
      consume,
    }, save)).status,
    401,
  );
  equal(
    (await handleWebhook(personalRequest({}, 'ftp_wh_bad'), { consume }, save))
      .status,
    401,
  );
  equal(
    (await handleWebhook(personalRequest({}, ''), { consume }, save)).status,
    401,
  );
  equal(
    (await handleWebhook(personalRequest(), {
      consume: () => Promise.resolve({ limited: true as const }),
    }, save)).status,
    429,
  );
  const res = await handleWebhook(personalRequest(), {
    consume: () => Promise.reject(new Error(personalKey)),
  }, save);
  equal(res.status, 503);
  equal((await res.text()).includes(personalKey), false);
  equal(
    (await handleWebhook(personalRequest({}, config.secret), {
      ...config,
      consume,
    }, save)).status,
    400,
  );
  equal(calls, 0);
});

Deno.test('credit in the title or body never suggests a debit', async () => {
  for (
    const [title, text] of [
      ['Nhận tiền', 'Số tiền: 150.000 VND | SD: 200.000 VND'],
      ['Báo có', 'Ghi có 150.000 VND'],
      ['Biến động số dư', 'Tai khoan ghi co 150.000 VND'],
      ['Thông báo', 'Biến động số dư: +150.000 VND'],
      ['Hoàn tiền', 'GD: 150.000 VND'],
    ]
  ) {
    equal((await notify(text, title)).writes.length, 0);
  }
});
Deno.test('separate marketing footers and signed balance changes preserve the actual payment', async () => {
  for (
    const body of [
      'GD:-150.000 VND | SD:+2.000.000 VND | Ưu đãi dành cho bạn',
      'GD:-150.000 VND\nƯu đãi giảm 100.000 VND',
      'Biến động số dư: -150.000 VND',
      'Bien dong so du -150000 VND | So du: 500 VND',
    ]
  ) {
    const { writes } = await notify(body, 'Giao dịch thành công');
    equal(writes.length, 1);
    equal(writes[0].row.metadata.original_amount_vnd, 150000);
  }
  equal((await notify('Số dư: -150.000 VND')).writes.length, 0);
  equal((await notify('Ưu đãi -150.000 VND')).writes.length, 0);
});
Deno.test('Techcombank expenses are parsed and income is ignored', async () => {
  const sendTcb = async (raw: string) => {
    const writes: { row: BankSuggestion; category: string | null }[] = [];
    const response = await handleWebhook(
      request(raw, { sender_app: 'Techcombank' }),
      config,
      (row, category) => {
        writes.push({ row, category });
        return Promise.resolve({ id: 'fixture', status: row.status });
      },
    );
    equal(response.status, 200);
    return { result: await response.json(), writes };
  };

  const expense = await sendTcb(
    'Tài khoản 324477779999\nSố tiền GD: - 10,000\nSố dư:  0\nTRAN THANH LOC chuyen',
  );
  equal(expense.result.success, true);
  equal(expense.writes.length, 1);
  equal(expense.writes[0].row.parsed_type, 'expense');
  equal(expense.writes[0].row.parsed_amount, '10.000');
  equal(expense.writes[0].row.sender_app, 'Techcombank');
  equal(expense.writes[0].row.note, 'TRAN THANH LOC chuyen');
  equal(expense.writes[0].category, 'Ăn uống');

  const income = await sendTcb(
    'Tài khoản 324477779999\nSố tiền GD: + 10,000\nSố dư:  10,000\nTRAN THANH LOC chuyen tien',
  );
  equal(income.result.ignored, true);
  equal(income.writes.length, 0);

  // Even if sender_app is wrong (e.g. MBBank from a reused Shortcut), ignore Techcombank income.
  const wrongSender = await notify(
    'Tài khoản 324477779999\nSố tiền GD: + 10,000\nSố dư:  10,000\nTRAN THANH LOC chuyen tien',
  );
  equal(wrongSender.result.ignored, true);
  equal(wrongSender.writes.length, 0);

  // Real Techcombank iOS push format: "- VND 500,000" / "+ VND 500,000" (currency before amount).
  const tcbPushExpense = await notify(
    '- VND 500,000\nTài khoản: 869977779999\nSố dư: VND  838,000\nTRAN THANH LOC chuyen. Ma tham chieu 523575',
  );
  equal(tcbPushExpense.writes.length, 1);
  equal(tcbPushExpense.writes[0].row.sender_app, 'Techcombank');
  equal(tcbPushExpense.writes[0].row.parsed_type, 'expense');
  equal(tcbPushExpense.writes[0].row.parsed_amount, '500.000');
  equal(tcbPushExpense.writes[0].row.note, 'TRAN THANH LOC chuyen');
  equal(
    tcbPushExpense.writes[0].row.raw_message,
    '- VND 500,000\nTài khoản: 8699xxx9999\nSố dư: xxx VNĐ\nTRAN THANH LOC chuyen. Ma tham chieu 523575',
  );
  equal(tcbPushExpense.writes[0].category, 'Ăn uống');

  const tcbPushIncome = await notify(
    '+ VND 500,000\nTài khoản: 869977779999\nSố dư: VND  1,338,000\nTRAN THANH LOC chuyen',
  );
  equal(tcbPushIncome.result.ignored, true);
  equal(tcbPushIncome.writes.length, 0);

  // Sacombank masks available credit limit in raw_message while extracting merchant into note.
  const sacombankWrites: { row: BankSuggestion; category: string | null }[] = [];
  const sacombankRes = await handleWebhook(
    request(
      'Sacombankpay: Thông báo giao dịch\nNgày 24/12/2026 22:12 thẻ Visa Platinum Cashback 8522 giao dịch 79,000 VND tại 9PAY*TikTok Shop S... Mã giao dịch 691216. Hạn mức khả dụng: 20,293,947 VND. Liên hệ 1800585888/+842835266060',
      { sender_app: 'Sacombank' },
    ),
    config,
    (row, category) => {
      sacombankWrites.push({ row, category });
      return Promise.resolve({ id: 'fixture', status: row.status });
    },
  );
  equal(sacombankRes.status, 200);
  equal(sacombankWrites.length, 1);
  equal(sacombankWrites[0].row.note, '9PAY*TikTok Shop S');
  equal(sacombankWrites[0].row.raw_message.includes('Hạn mức khả dụng: xxx VND'), true);
  equal(sacombankWrites[0].row.raw_message.includes('20,293,947'), false);

  // MB VISA must stay MBBank (not Techcombank), extract merchant note, and mask Hạn mức còn lại.
  const mbVisaWrites: { row: BankSuggestion; category: string | null }[] = [];
  const mbVisaRes = await handleWebhook(
    request(
      'Thông báo biến động số dư\nMB VISA: SD THE [484804....2354]|Ngày GD: [2026-12-17 12:47:36]|Số tiền GD: - 165,556 VND|Hạn mức còn lại: 40,823,444 VND|Nội dung giao dịch: Giao dịch chi tiêu tại Google YouTubePremium',
      { sender_app: 'MBBank' },
    ),
    config,
    (row, category) => {
      mbVisaWrites.push({ row, category });
      return Promise.resolve({ id: 'fixture', status: row.status });
    },
  );
  equal(mbVisaRes.status, 200);
  equal(mbVisaWrites.length, 1);
  equal(mbVisaWrites[0].row.sender_app, 'MBBank');
  equal(mbVisaWrites[0].row.parsed_type, 'expense');
  equal(mbVisaWrites[0].row.parsed_amount, '165.556');
  equal(mbVisaWrites[0].row.note, 'Google YouTubePremium');
  equal(mbVisaWrites[0].row.raw_message.includes('Hạn mức còn lại: xxx VND'), true);
  equal(mbVisaWrites[0].row.raw_message.includes('40,823,444'), false);

  // Shinhan (SOL Vietnam) credit card alert without VND suffix.
  const shinhanWrites: { row: BankSuggestion; category: string | null }[] = [];
  const shinhanRes = await handleWebhook(
    request(
      'Giao dịch được chấp nhận TRAN THANH LOC(**87) Thời gian: 29-12-2026 08:33 Số tiền: 79,994 Cửa hàng: PLX_SAI GON_CH08 Hạn mức tín dụng còn lại: 32,920,006',
      { sender_app: 'SOL Vietnam', title: 'Giao dịch thẻ được duyệt' },
    ),
    config,
    (row, category) => {
      shinhanWrites.push({ row, category });
      return Promise.resolve({ id: 'fixture', status: row.status });
    },
  );
  equal(shinhanRes.status, 200);
  equal(shinhanWrites.length, 1);
  equal(shinhanWrites[0].row.sender_app, 'Shinhan');
  equal(shinhanWrites[0].row.parsed_type, 'expense');
  equal(shinhanWrites[0].row.parsed_amount, '79.994');
  equal(shinhanWrites[0].row.note, 'PLX_SAI GON_CH08');
  equal(shinhanWrites[0].category, 'Phương tiện');
  equal(
    shinhanWrites[0].row.raw_message.includes(
      'Hạn mức tín dụng còn lại: xxx VND',
    ),
    true,
  );
  equal(shinhanWrites[0].row.raw_message.includes('32,920,006'), false);

  // Even if sender_app is omitted, detect Techcombank from "Số tiền GD: +/- ...".
  const writesNoSender: { row: BankSuggestion; category: string | null }[] = [];
  const resNoSender = await handleWebhook(
    request('Tài khoản 324477779999\nSố tiền GD: - 10,000\nSố dư:  0\nTRAN THANH LOC chuyen'),
    config,
    (row, category) => {
      writesNoSender.push({ row, category });
      return Promise.resolve({ id: 'fixture', status: row.status });
    },
  );
  equal(resNoSender.status, 200);
  equal(writesNoSender.length, 1);
  equal(writesNoSender[0].row.sender_app, 'Techcombank');
  equal(writesNoSender[0].row.parsed_amount, '10.000');
});

Deno.test('MBBank balance-change header does not truncate the transaction', async () => {
  const { result, writes } = await notify(
    'Tho\u0302ng ba\u0301o bie\u0302\u0301n \u0111o\u0323\u0302ng so\u0302\u0301 du\u031b\nTK 69xxx999|GD: -25,000VND 25/12/26 13:56 |SD: 2,928,960VND|DEN: DEMO - 1000|ND: banh mi',
  );
  equal(result.success, true);
  equal(writes.length, 1);
  equal(writes[0].row.parsed_amount, '25.000');
  equal(writes[0].row.note, 'banh mi');
  equal(writes[0].row.raw_message.includes('SD: xxxVND'), true);
  equal(writes[0].row.raw_message.includes('2,928,960'), false);
  equal(writes[0].row.sender_app, 'MBBank');
});

Deno.test('status after a memo is respected and memo words alone do not override the transaction', async () => {
  equal(
    (await notify(
      'GD:-150.000 VND | ND: thanh toán tiền điện. Giao dịch không thành công',
    )).writes.length,
    0,
  );
  equal(
    (await notify('GD:-150.000 VND | ND: demo. Giao dịch đang xử lý')).result
      .code,
    'BANK_PENDING',
  );
  equal((await notify('GD:-150.000 VND | ND: demo thất bại')).writes.length, 1);
});

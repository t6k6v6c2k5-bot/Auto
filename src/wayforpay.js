// WayForPay (wiki.wayforpay.com): оплата через защищённую страницу, подтверждение — серверный вызов serviceUrl с подписью HMAC_MD5.
// Тестовый мерчант из документации: WAYFORPAY_MERCHANT=test_merch_n1, WAYFORPAY_SECRET=flk3409refn54t54t*FNJRET, WAYFORPAY_DOMAIN=www.market.ua
import { createHmac } from 'node:crypto';
import { cfg } from './config.js';

export const PAY_URL = 'https://secure.wayforpay.com/pay';
const API_URL = 'https://api.wayforpay.com/api';

const domain = () => cfg.wfpDomain || (cfg.baseUrl ? new URL(cfg.baseUrl).host : '');
const sign = (parts) => createHmac('md5', cfg.wfpSecret).update(parts.join(';'), 'utf8').digest('hex');
const eq = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && a.toLowerCase() === b.toLowerCase();
// сумма в гривнах строкой: подпись и поля формы обязаны содержать одно и то же значение
export const hryvnia = (kop) => String(Number((kop / 100).toFixed(2)));

// поля формы для POST на PAY_URL (браузер отправляет сам: серверный запрос к странице оплаты упирается в защиту от ботов)
export function buildForm({ order, productName, returnUrl, serviceUrl, lang }) {
  const amount = hryvnia(order.amount), date = Math.floor(Date.now() / 1000), name = String(productName).slice(0, 120);
  const sig = sign([cfg.wfpMerchant, domain(), order.id, date, amount, 'UAH', name, 1, amount]);
  return {
    action: PAY_URL,
    fields: {
      merchantAccount: cfg.wfpMerchant, merchantDomainName: domain(), merchantTransactionSecureType: 'AUTO', merchantSignature: sig,
      orderReference: order.id, orderDate: String(date), amount, currency: 'UAH',
      'productName[]': name, 'productCount[]': '1', 'productPrice[]': amount,
      language: ({ uk: 'UA', ru: 'RU', en: 'EN' })[lang] || 'UA', returnUrl, serviceUrl,
      ...(order.email ? { clientEmail: order.email } : {}),
    },
  };
}

// тело вебхука приходит как JSON (иногда единственным ключом urlencoded-формы)
export function parseCallback(raw) {
  try { return JSON.parse(raw); } catch { /* возможно urlencoded */ }
  try { const k = [...new URLSearchParams(raw).keys()][0]; return k ? JSON.parse(k) : null; } catch { return null; }
}
const callbackParts = (c) => [c.merchantAccount, c.orderReference, c.amount, c.currency, c.authCode, c.cardPan, c.transactionStatus, c.reasonCode];
export const verifyCallback = (c) => Boolean(cfg.wfpSecret && c && c.merchantAccount === cfg.wfpMerchant && eq(String(c.merchantSignature || ''), sign(callbackParts(c))));
// оплачено: подпись верна, статус Approved, сумма и валюта совпадают с заказом
export const isPaid = (c, order) => verifyCallback(c) && c.transactionStatus === 'Approved' && c.currency === 'UAH' && Math.abs(Number(c.amount) - order.amount / 100) < 0.005 && c.orderReference === order.id;
// ответ, который WayForPay ждёт от нас (иначе повторяет 4 дня)
export function callbackAnswer(orderReference) {
  const time = Math.floor(Date.now() / 1000);
  return { orderReference, status: 'accept', time, signature: sign([orderReference, 'accept', time]) };
}

// страховочная проверка статуса на странице «успех», если вебхук ещё не пришёл
export async function checkStatus(orderReference) {
  const r = await fetch(API_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(12000), body: JSON.stringify({ transactionType: 'CHECK_STATUS', merchantAccount: cfg.wfpMerchant, orderReference, merchantSignature: sign([cfg.wfpMerchant, orderReference]), apiVersion: 1 }) });
  if (!r.ok) throw new Error('wayforpay ' + r.status);
  return r.json();
}

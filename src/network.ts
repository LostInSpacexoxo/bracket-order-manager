import { parse } from 'lossless-json';

// Retain numeric wire tokens before the SDK can round prices or large IDs.
export const network = {
  timeout: 12_000,
  transformResponse: [
    (body: string) => parse(body, null, (token) => (/^-?\d{1,15}$/.test(token) ? Number(token) : token)),
  ],
};

// Gate overwrites constructor headers. Install its decimal-contract opt-in at
// the request transform, preserving the SDK's already signed JSON payload.
export const gateNetwork = {
  ...network,
  transformRequest: [
    (body: unknown, headers: { set(name: string, value: string): unknown }) => {
      headers.set('X-Gate-Size-Decimal', '1');
      return typeof body === 'string' ? body : JSON.stringify(body);
    },
  ],
};

import { parse } from 'lossless-json';

// Retain numeric wire tokens before the SDK can round prices or large IDs.
export const network = {
  timeout: 12_000,
  transformResponse: [(body: string) => parse(body, null, token =>
    /^-?\d{1,15}$/.test(token) ? Number(token) : token)]
};

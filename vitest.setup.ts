import '@testing-library/jest-dom';

// Polyfill global fetch if needed
if (!global.fetch) {
  // @ts-ignore
  global.fetch = vi.fn();
}

// Secrets the API routes check
process.env.AMIRA_API_SECRET_KEY = 'test_api_token';
process.env.VAPI_WEBHOOK_SECRET = 'test_vapi_secret';

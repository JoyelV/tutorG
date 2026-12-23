/** Obviously fake values. Nothing here works against a real service. */
export const testEnv = {
  NODE_ENV: 'test',
  PORT: '0',
  MONGO_URI: 'mongodb://127.0.0.1:27017/tutorg-test',
  JWT_SECRET: 'test-jwt-secret',
  JWT_REFRESH_SECRET: 'test-jwt-refresh-secret',
  CLIENT_URL: 'http://localhost:3000',
  CLOUDINARY_CLOUD_NAME: 'test-cloud',
  CLOUDINARY_API_KEY: 'test-key',
  CLOUDINARY_API_SECRET: 'test-secret',
  STRIPE_SECRET_KEY: 'sk_test_fake',
  STRIPE_WEBHOOK_SECRET: 'whsec_fake_for_tests',
  EMAIL_USER: 'mailer@example.test',
  EMAIL_PASS: 'test-pass',
};

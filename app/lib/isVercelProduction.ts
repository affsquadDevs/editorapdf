export function isVercelProduction() {
  return process.env.NODE_ENV === 'production'
    && process.env.VERCEL === '1'
    && process.env.VERCEL_ENV === 'production'
    && process.env.VERCEL_TARGET_ENV === 'production';
}

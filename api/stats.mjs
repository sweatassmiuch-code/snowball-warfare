import { handleStats } from '../lib/stats-api.mjs';

export default function handler(req, res) {
  return handleStats(req, res);
}

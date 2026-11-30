import { handleTrack } from '../lib/stats-api.mjs';

export default function handler(req, res) {
  return handleTrack(req, res);
}

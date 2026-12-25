import { asyncHandler } from '../../../shared/middleware/asyncHandler.js';
import { activeSession } from '../repositories/session.repository.js';
import { verifyToken } from '../../../shared/utils/crypto.js';
import { AuthenticationError } from '../../../shared/errors/index.js';

export const authenticate = asyncHandler(async (req, _res, next) => {
  const header = req.headers.authorization;
  const invalid = new AuthenticationError('Invalid or expired access token');
  if (!header?.startsWith('Bearer ')) throw invalid;
  let token;
  try {
    token = verifyToken(header.slice(7));
  } catch {
    throw invalid;
  }
  if (!(await activeSession(token))) throw invalid;
  req.user = { id: token.sub, email: token.email, sessionId: token.sid };
  next();
});

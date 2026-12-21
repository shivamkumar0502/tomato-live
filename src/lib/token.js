import jwt from 'jsonwebtoken';

const ALGORITHM = 'HS256';

export function signToken(user, secret) {
  return jwt.sign({ role: user.role }, secret, {
    algorithm: ALGORITHM,
    subject: String(user._id),
    expiresIn: '7d',
  });
}

// Naming the algorithm stops a token from choosing a weaker one for itself.
export function readToken(token, secret) {
  const payload = jwt.verify(token, secret, { algorithms: [ALGORITHM] });
  return { id: payload.sub, role: payload.role };
}

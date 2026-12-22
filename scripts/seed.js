// Creates one login per role. Usage: DEMO_PASSWORD=... npm run seed
import mongoose from 'mongoose';
import { User } from '../src/models/index.js';
import { hashPassword } from '../src/lib/password.js';

const { MONGO_URL, DEMO_PASSWORD } = process.env;
if (!MONGO_URL || !DEMO_PASSWORD || DEMO_PASSWORD.length < 8) {
  throw new Error('Set MONGO_URL and DEMO_PASSWORD (8+ characters)');
}

await mongoose.connect(MONGO_URL);
const passwordHash = await hashPassword(DEMO_PASSWORD);
for (const role of ['customer', 'restaurant', 'rider', 'admin']) {
  const email = `${role}@tomato.test`;
  const location = role === 'restaurant' ? { lat: 12.9716, lng: 77.5946 } : undefined;
  // upsert = update if it exists, otherwise create. Safe to run twice.
  const user = await User.findOneAndUpdate(
    { email },
    { $set: { role, name: `Demo ${role}`, passwordHash, ...(location && { location }) } },
    { upsert: true, returnDocument: 'after' }
  );
  console.log(`ready: ${email}  id ${user._id}`);
}
await mongoose.disconnect();

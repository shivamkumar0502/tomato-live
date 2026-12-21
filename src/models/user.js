import mongoose from 'mongoose';

export const ROLES = ['customer', 'restaurant', 'rider', 'admin'];

const userSchema = new mongoose.Schema(
  {
    role: { type: String, enum: ROLES, required: true },
    name: { type: String, required: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, required: true, select: false },

    // Restaurants only: where the food is picked up.
    location: { lat: Number, lng: Number },

    // Riders only. The live position is in Redis, because it changes every 5 seconds.
    capacity: { type: Number, default: 2, min: 1 },
    // Accepted orders plus offers waiting for an answer.
    usedSlots: { type: Number, default: 0, min: 0 },
  },
  { timestamps: true }
);

export const User = mongoose.model('User', userSchema);

import mongoose from 'mongoose';
import { User, Order, Offer, WebhookEvent } from '../models/index.js';

export async function connectMongo(url) {
  await mongoose.connect(url, { serverSelectionTimeoutMS: 10_000 });
  // Our safety rules live in unique indexes, so wait until they exist
  // before accepting any request.
  await Promise.all([User, Order, Offer, WebhookEvent].map((model) => model.init()));
}

export async function pingMongo() {
  await mongoose.connection.db.admin().ping();
}

export async function closeMongo() {
  await mongoose.disconnect();
}

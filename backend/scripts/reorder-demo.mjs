// Re-inserts demo videos so _id order (used by the feed + cursor) matches createdAt.
import "dotenv/config";
import mongoose from "mongoose";
await mongoose.connect(`${process.env.MONGO_URI}/${process.env.DB_NAME || "streamify"}`);
const db = mongoose.connection.db;
const V = db.collection("videos");
// newest first on the home feed
const order = [/REST API/, /^Sintel/, /VS Code/, /^Big Buck/, /^JWT/, /^Next\.js/, /^Tears/, /^MongoDB/, /^Git Commands/, /^Elephants/, /Redux Toolkit/];
const docs = [];
for (const re of order) { const d = await V.findOne({ title: re }); if (!d) throw new Error("missing " + re); docs.push(d); }
const map = new Map();
// insert oldest first so the newest gets the largest _id
for (let p = docs.length - 1; p >= 0; p--) {
  const old = docs[p];
  const created = new Date(Date.now() - (1 + p * 3) * 86400000 - p * 5 * 3600000);
  const copy = { ...old, _id: new mongoose.Types.ObjectId(), createdAt: created, updatedAt: created };
  await V.insertOne(copy);
  map.set(old._id.toString(), copy._id);
  await new Promise((r) => setTimeout(r, 1100)); // distinct ObjectId seconds
}
for (const [o, n] of map) {
  const oid = new mongoose.Types.ObjectId(o);
  await db.collection("likes").updateMany({ video: oid }, { $set: { video: n } });
  await db.collection("comments").updateMany({ video: oid }, { $set: { video: n } });
}
for (const coll of ["playlists", "users"]) {
  const field = coll === "playlists" ? "videos" : "watchHistory";
  for (const d of await db.collection(coll).find({ [field]: { $in: docs.map((x) => x._id) } }).toArray())
    await db.collection(coll).updateOne({ _id: d._id }, { $set: { [field]: d[field].map((id) => map.get(id.toString()) || id) } });
}
await V.deleteMany({ _id: { $in: docs.map((d) => d._id) } });
const now = await V.find({}, { projection: { title: 1, createdAt: 1 } }).sort({ _id: -1 }).toArray();
now.forEach((v) => console.log(v.createdAt.toISOString().slice(0, 10), v.title));
await mongoose.disconnect();

// Demo content seeder for the live Streamify database.
// 1) Deletes the known test videos (and their likes/comments/Cloudinary files)
// 2) Creates demo channels, videos, comments, likes, subscriptions, tweets, playlists
// Usage (from backend/): node scripts/seed-demo.mjs <seed-media-dir>
import "dotenv/config";
import fs from "fs";
import path from "path";
import crypto from "crypto";
import mongoose from "mongoose";
import { v2 as cloudinary } from "cloudinary";
import { User } from "../src/models/user.models.js";
import { Video } from "../src/models/video.models.js";
import { Comment } from "../src/models/comment.model.js";
import { Like } from "../src/models/like.model.js";
import { Tweet } from "../src/models/tweet.model.js";
import { Playlist } from "../src/models/playlist.model.js";
import { Subscription } from "../src/models/subscription.model.js";

const media = process.argv[2];
if (!media) throw new Error("Pass the seed-media directory");
const content = JSON.parse(fs.readFileSync(path.join(media, "content.json"), "utf8"));

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

const TEST_VIDEO_IDS = [
  "6adb3d8966485ae81d13eaf4", "6adb40f27ff67ff1c3edab96", "6adb4333de157bf3fa4a2f2a",
  "6adb4573d0af1fbfd52a59e0", "6adb4579d0af1fbfd52a59e1", "6adf45314499f8a94a670dad",
  "6af9c00acca241c6bfcd92d3", "6af9c684cca241c6bfcd92da",
];
const EXISTING_USERS = ["waleedakram", "muhammadwaleedakram", "muhammadwaleed"];

const daysAgo = (d, h = 0) => new Date(Date.now() - d * 86400000 - h * 3600000);
const fmt = (s) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(Math.round(s % 60)).padStart(2, "0")}`;
const upload = (file, resource_type) =>
  cloudinary.uploader.upload(file, { resource_type, folder: "streamify-demo", ...(resource_type === "video" ? { chunk_size: 6000000 } : {}) });

await mongoose.connect(`${process.env.MONGO_URI}/${process.env.DB_NAME || "streamify"}`);
console.log("connected");

// ---------- 1) Remove test videos
const testVideos = await Video.find({ _id: { $in: TEST_VIDEO_IDS } });
for (const v of testVideos) {
  if (v.videoPublicId) await cloudinary.uploader.destroy(v.videoPublicId, { resource_type: "video" }).catch(() => {});
  if (v.thumbnail?.publicId && v.thumbnail.publicId !== v.videoPublicId)
    await cloudinary.uploader.destroy(v.thumbnail.publicId).catch(() => {});
}
const testComments = await Comment.find({ video: { $in: TEST_VIDEO_IDS } }).select("_id");
await Like.deleteMany({ $or: [{ video: { $in: TEST_VIDEO_IDS } }, { comment: { $in: testComments.map((c) => c._id) } }] });
await Comment.deleteMany({ video: { $in: TEST_VIDEO_IDS } });
await Video.deleteMany({ _id: { $in: TEST_VIDEO_IDS } });
await User.updateMany({}, { $pull: { watchHistory: { $in: TEST_VIDEO_IDS.map((id) => new mongoose.Types.ObjectId(id)) } } });
console.log("removed test videos:", testVideos.length);

// ---------- 2) Channels
const credentials = [];
const users = {};
for (const c of content.channels) {
  let u = await User.findOne({ username: c.username });
  if (!u) {
    const avatar = await upload(path.join(media, "avatars", `${c.key}.png`), "image");
    const cover = await upload(path.join(media, "covers", `${c.key}.png`), "image");
    const password = crypto.randomBytes(9).toString("base64url");
    u = await User.create({
      username: c.username, email: c.email, fullName: c.fullName, password,
      avatar: { url: avatar.secure_url, publicId: avatar.public_id },
      coverImage: { url: cover.secure_url, publicId: cover.public_id },
    });
    credentials.push({ username: c.username, email: c.email, password });
  }
  else if (u.email.endsWith("@streamify.dev")) {
    // demo account from an earlier run: issue a fresh password so it's recorded
    const password = crypto.randomBytes(9).toString("base64url");
    u.password = password;
    await u.save();
    credentials.push({ username: c.username, email: c.email, password });
  }
  users[c.key] = u;
  console.log("channel", c.username);
}
const existing = await User.find({ username: { $in: EXISTING_USERS } });

// ---------- 3) Videos
const videos = {};
let i = 0;
for (const v of content.videos) {
  const owner = users[v.channel];
  let doc = await Video.findOne({ owner: owner._id, title: v.title });
  if (!doc) {
    const vid = await upload(path.join(media, "videos", `${v.key}.mp4`), "video");
    const th = await upload(path.join(media, "thumbs", `${v.key}.png`), "image");
    doc = await Video.create({
      title: v.title, description: v.description,
      videoFile: vid.secure_url, videoPublicId: vid.public_id,
      thumbnail: { url: th.secure_url, publicId: th.public_id },
      duration: fmt(Number(vid.duration || 0)), views: v.views, isPublished: true, owner: owner._id,
    });
    const created = daysAgo(2 + i * 3, i * 5);
    await Video.collection.updateOne({ _id: doc._id }, { $set: { createdAt: created, updatedAt: created } });
  }
  videos[v.key] = doc;
  i++;
  console.log("video", v.key);
}

// ---------- 4) Subscriptions (channels follow each other + existing accounts follow all)
const allUsers = [...Object.values(users), ...existing];
for (const sub of allUsers)
  for (const chan of Object.values(users))
    if (!sub._id.equals(chan._id))
      await Subscription.updateOne({ subscriber: sub._id, channel: chan._id }, { $setOnInsert: { subscriber: sub._id, channel: chan._id } }, { upsert: true });

// ---------- 5) Comments + likes
const commentText = [
  "This is the clearest explanation I've found. Thank you!",
  "Finally understood this. Can you do one on testing next?",
  "Saved to my playlist, super useful 🔥",
  "The visuals in this are amazing.",
  "Great pacing, no fluff. Subscribed!",
  "Watched it twice, learned something new both times.",
];
let k = 0;
for (const v of Object.values(videos)) {
  if (await Comment.exists({ video: v._id })) continue;
  const commenters = allUsers.filter((u) => !u._id.equals(v.owner)).slice(0, 3);
  for (const u of commenters) {
    const c = await Comment.create({ content: commentText[k++ % commentText.length], video: v._id, owner: u._id });
    await Like.create({ comment: c._id, likedBy: v.owner });
  }
  for (const u of allUsers) if (!u._id.equals(v.owner)) await Like.create({ video: v._id, likedBy: u._id });
}

// ---------- 6) Community posts (tweets)
const posts = {
  codecraft: ["New video on JWT refresh tokens is live. Stop storing tokens in localStorage 🔐", "Next week: rate limiting and caching with Redis. What should I cover?"],
  bytebites: ["Hot take: learn React first, then Next.js. Full video on my channel.", "Which VS Code extension can't you live without? 👇"],
  pixelframe: ["All films on this channel are open movies from the Blender Foundation (CC BY). Support open-source art! 🎬"],
};
for (const [key, list] of Object.entries(posts))
  for (const content2 of list)
    if (!(await Tweet.exists({ owner: users[key]._id, content: content2 })))
      await Tweet.create({ content: content2, owner: users[key]._id });

// ---------- 7) Playlists
const lists = [
  { owner: "codecraft", name: "Backend Masterclass", description: "Node.js, Express, MongoDB and auth, start to finish.", vids: ["rest-api", "jwt", "aggregation"] },
  { owner: "codecraft", name: "Frontend Essentials", description: "React and state management.", vids: ["redux", "nextjs"] },
  { owner: "pixelframe", name: "Blender Open Movies", description: "Clips from the Blender Foundation's open movies (CC BY).", vids: ["bbb", "sintel", "tos", "ed"] },
];
for (const l of lists)
  if (!(await Playlist.exists({ owner: users[l.owner]._id, name: l.name })))
    await Playlist.create({ name: l.name, description: l.description, owner: users[l.owner]._id, videos: l.vids.map((x) => videos[x]._id) });

// ---------- 8) Watch history for existing accounts
for (const u of existing)
  await User.updateOne({ _id: u._id }, { $addToSet: { watchHistory: { $each: Object.values(videos).slice(0, 5).map((v) => v._id) } } });

if (credentials.length) {
  const credFile = path.join(media, "..", "demo-logins.json");
  fs.writeFileSync(credFile, JSON.stringify(credentials, null, 2));
  console.log("demo logins saved to", credFile);
}
console.log("done");
await mongoose.disconnect();

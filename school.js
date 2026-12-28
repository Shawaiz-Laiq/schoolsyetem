// School ka alag database: students aur teachers. Parent database se bilkul juda.
import { Router } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
const { Schema } = mongoose;

const db = mongoose.createConnection();
if (process.env.SCHOOL_MONGODB_URI) db.openUri(process.env.SCHOOL_MONGODB_URI, { dbName: "school_main" }).catch((e) => console.error("School database:", e.message));

const text = { type: String, default: "", trim: true };
const need = { type: String, required: true, trim: true };
const fields = (list) => Object.fromEntries(list.split(" ").map((k) => [k, text]));

const Student = db.model("Student", new Schema({
  student: need, cls: need, father: need, bform: { ...need, unique: true },
  ...fields("mother cnic job phone parentEmail address dob disability school lastClass obtained total subjects reason guardianType guardian relation fatherCert motherCert admitted promoted passedOut"),
  fatherDead: Boolean, motherDead: Boolean, deleted: Boolean,
}));
const Teacher = db.model("Teacher", new Schema({
  id: { ...need, unique: true }, name: need,
  passwordHash: { type: String, required: true, select: false },
  ...fields("phone email qualification classTeacher reopen closed"),
  tt: { type: Schema.Types.Mixed, default: {} },
  blocked: Boolean, attBlocked: Boolean, deleted: Boolean,
}, { id: false, minimize: false }));

// Baaki sara data (attendance, fees, classes, exams...) key aur value ki shakal me
const Store = db.model("Store", new Schema({ key: { ...need, unique: true }, value: String }));
const TEACHER_KEYS = ["teacher2_attendance", "teacher2_marks", "teacher2_papers", "teacher2_sent", "teacher2_pcomplaints", "teacher2_messages", "school_onlinesub", "school_onlineexams", "school_examdesk", "school_bank"];

const r = Router();
const wrap = (fn) => (req, res, next) => fn(req, res).catch((e) => (e.code === 11000 ? res.status(409).json({ error: "This ID or B-Form number already exists." }) : next(e)));
export const staffSecret = () => `${process.env.JWT_SECRET}:staff`; // parent token yahan nahi chalta

r.use((req, res, next) => (process.env.SCHOOL_MONGODB_URI ? next() : res.status(500).json({ error: "SCHOOL_MONGODB_URI is not set on the server." })));

// browser me /api/school/health khol kar asli masla dekhen (password nahi dikhata)
r.get("/health", async (req, res) => {
  try {
    if (db.readyState !== 1) await db.openUri(process.env.SCHOOL_MONGODB_URI, { dbName: "school_main", serverSelectionTimeoutMS: 8000 });
    await db.db.collection("teachers").findOne();
    res.json({ ok: true, database: db.name });
  } catch (e) {
    res.status(500).json({ ok: false, reason: String(e.message).replace(/mongodb(\+srv)?:\/\/\S+/g, "[link hidden]") });
  }
});

r.post("/teacher-login", wrap(async (req, res) => {
  const t = await Teacher.findOne({ id: String(req.body.id || "").trim() }).select("+passwordHash");
  const ok = t && !t.blocked && !t.deleted && (await bcrypt.compare(String(req.body.password || ""), t.passwordHash));
  if (!ok) return res.status(401).json({ error: "Wrong ID or password." });
  const { passwordHash, ...teacher } = t.toObject();
  res.json({ teacher, token: jwt.sign({ role: "teacher", id: t.id }, staffSecret(), { expiresIn: "12h" }) });
}));

// Neeche sab ke liye login zaroori hai
r.use((req, res, next) => {
  try {
    req.user = jwt.verify((req.get("authorization") || "").replace("Bearer ", ""), staffSecret());
    next();
  } catch {
    res.status(401).json({ error: "Please log in" });
  }
});
const only = (...roles) => (req, res, next) => (roles.includes(req.user.role) ? next() : res.status(403).json({ error: "Not allowed" }));

// password kabhi seedha save nahi hota
const clean = async ({ password, passwordHash, _id, ...body }) =>
  (password ? { ...body, passwordHash: await bcrypt.hash(String(password), 10) } : body);

function crud(path, Model, readers, writers) {
  // teacher ko CNIC aur certificate wali cheezein nahi milti
  r.get(path, only(...readers), wrap(async (req, res) => res.json(await Model.find({}, req.user.role === "teacher" ? "student cls father mother phone address dob bform admitted deleted" : undefined).lean())));
  r.post(path, only(...writers), wrap(async (req, res) => {
    const doc = await Model.create(await clean(req.body));
    const { passwordHash, ...safe } = doc.toObject();
    res.status(201).json(safe);
  }));
  r.put(`${path}/:key`, only(...writers), wrap(async (req, res) => {
    const doc = await Model.findByIdAndUpdate(req.params.key, await clean(req.body), { new: true, runValidators: true }).lean();
    doc ? res.json(doc) : res.status(404).json({ error: "Record not found" });
  }));
  // delete = sirf nishaan, data mehfooz rehta hai
  r.delete(`${path}/:key`, only(...writers), wrap(async (req, res) => {
    await Model.findByIdAndUpdate(req.params.key, { deleted: true });
    res.json({ ok: true });
  }));
}
r.get("/store", only("manager", "reception", "teacher"), wrap(async (req, res) => res.json(await Store.find({}, "key value -_id").lean())));
r.put("/store/:key", only("manager", "reception", "teacher"), wrap(async (req, res) => {
  const { key } = req.params;
  if (req.user.role === "teacher" && !TEACHER_KEYS.includes(key)) return res.status(403).json({ error: "Not allowed" });
  await Store.updateOne({ key }, { value: String(req.body.value) }, { upsert: true });
  res.json({ ok: true });
}));

crud("/students", Student, ["manager", "reception", "teacher"], ["manager", "reception"]);
crud("/teachers", Teacher, ["manager", "reception"], ["manager"]);

export default r;
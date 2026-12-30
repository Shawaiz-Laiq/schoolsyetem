// School ka alag database: students aur teachers. Parent database se bilkul juda.
import { Router } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
const { Schema } = mongoose;

const db = mongoose.createConnection();
if (process.env.SCHOOL_MONGODB_URI) db.openUri(process.env.SCHOOL_MONGODB_URI, { dbName: "school_new" }).catch((e) => console.error("School database:", e.message));

const text = { type: String, default: "", trim: true };
const need = { type: String, required: true, trim: true };
const fields = (list) => Object.fromEntries(list.split(" ").map((k) => [k, text]));

export const Student = db.model("Student", new Schema({
  student: need, cls: need, father: need, bform: { ...need, unique: true },
  ...fields("mother cnic job phone parentEmail address dob disability school lastClass obtained total subjects reason guardianType guardian relation fatherCert motherCert admitted promoted passedOut"),
  fatherDead: Boolean, motherDead: Boolean, deleted: Boolean,
}));
const Teacher = db.model("Teacher", new Schema({
  id: { ...need, unique: true }, name: need,
  passwordHash: { type: String, required: true, select: false },
  ...fields("phone email qualification classTeacher reopen closed joined"),
  tt: { type: Schema.Types.Mixed, default: {} },
  blocked: Boolean, attBlocked: Boolean, deleted: Boolean,
  seenAt: { type: Date, select: false }, away: { type: Boolean, select: false }, // online status
}, { id: false, minimize: false }));

// Baaki sara data (attendance, fees, classes, exams...) key aur value ki shakal me
export const Store = db.model("Store", new Schema({ key: { ...need, unique: true }, value: String }));
const TEACHER_KEYS = ["teacher2_attendance", "teacher2_marks", "teacher2_papers", "teacher2_sent", "teacher2_pcomplaints", "teacher2_messages", "school_onlinesub", "school_online", "school_examdesk", "school_bank", "teacher2_progressReports"];

const TEACHER_HIDDEN = ["school_parents", "teacher2_payments", "teacher2_discounts", "teacher2_feeStructure", "teacher2_studentFeeSettings"];

const r = Router();
const wrap = (fn) => (req, res, next) => fn(req, res).catch((e) => (e.code === 11000 ? res.status(409).json({ error: "This ID or B-Form number already exists." }) : next(e)));
export const staffSecret = () => `${process.env.JWT_SECRET}:staff`; // parent token yahan nahi chalta

r.use((req, res, next) => (process.env.SCHOOL_MONGODB_URI ? next() : res.status(500).json({ error: "SCHOOL_MONGODB_URI is not set on the server." })));

// browser me /api/school/health khol kar asli masla dekhen (password nahi dikhata)
r.get("/health", async (req, res) => {
  try {
    if (db.readyState !== 1) await db.openUri(process.env.SCHOOL_MONGODB_URI, { dbName: "school_new", serverSelectionTimeoutMS: 8000 });
    await db.db.collection("teachers").findOne();
    res.json({ ok: true, database: db.name });
  } catch (e) {
    res.status(500).json({ ok: false, reason: String(e.message).replace(/mongodb(\+srv)?:\/\/\S+/g, "[link hidden]") });
  }
});

// ---------- Student online exam ----------
const Sub = db.model("Sub", new Schema({ examId: String, studentKey: String, data: Schema.Types.Mixed }).index({ examId: 1, studentKey: 1 }, { unique: true }));
const list = async (key) => JSON.parse((await Store.findOne({ key }).lean())?.value || "[]");
const examSecret = () => `${staffSecret()}:exam`;
const ALPHA = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
// website wale examPassword jaisa hi
const examPassword = (examId, key, salt = "") => {
  let h = 2166136261;
  for (const c of `${examId}|${key}|school${salt}`) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; }
  let out = "";
  for (let i = 0; i < 6; i++) { out += ALPHA[h % 31]; h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0; }
  return out;
};
const examTries = new Map();
const done = async (examId, key) => (await Sub.exists({ examId, studentKey: key })) || (await list("school_onlinesub")).some((x) => String(x.examId) === examId && x.studentKey === key);

// Kaun paper de raha hai, Manager ne roka ya dobara waqt diya
const Session = db.model("ExamSession", new Schema({
  examId: String, studentKey: String, name: String, cls: String, roll: String,
  blocked: Boolean, until: Date, endsAt: Date, seenAt: Date, draft: Schema.Types.Mixed,
}).index({ examId: 1, studentKey: 1 }, { unique: true }));
const stopped = (exam, s) => (!exam || exam.status !== "live" ? "The Manager has stopped this exam." : s?.blocked ? "The Manager has stopped your paper." : "");
// bache hue second: Manager ka diya hua waqt, warna exam ka time
function timeLeft(exam, s) {
  if (s?.until && s.until > Date.now()) return Math.round((s.until - Date.now()) / 1000);
  const [day, time] = new Date().toLocaleString("sv-SE", { timeZone: "Asia/Karachi" }).split(" "); // "2026-12-28 14:05:09"
  const [h, m, sec] = time.split(":").map(Number), now = h * 3600 + m * 60 + sec;
  const start = Number(exam.start.slice(0, 2)) * 3600 + Number(exam.start.slice(3, 5)) * 60;
  return exam.date === day && now >= start ? Math.max(0, start + Number(exam.minutes) * 60 - now) : 0;
}
const readToken = (token) => { try { return jwt.verify(token, examSecret()); } catch { return null; } };

r.post("/exam-ping", wrap(async (req, res) => {
  const who = readToken(req.body.token);
  if (!who) return res.status(401).json({ error: "Please log in again." });
  const exam = (await list("school_online")).find((e) => String(e.id) === who.examId);
  const id = { examId: who.examId, studentKey: who.key };
  const s = await Session.findOne(id).lean();
  const stop = stopped(exam, s), seconds = stop ? 0 : timeLeft(exam, s);
  await Session.updateOne(id, { seenAt: new Date(), ...(req.body.draft && { draft: req.body.draft }), ...(seconds > 0 && { endsAt: new Date(Date.now() + seconds * 1000) }) }, { upsert: true });
  res.json({ stop, seconds });
}));

r.post("/exam-login", wrap(async (req, res) => {
  const id = String(req.body.id || "").trim(), pw = String(req.body.password || "").trim().toUpperCase();
  const tk = `${req.ip}:${id}`, t = examTries.get(tk) || { n: 0, until: 0 };
  if (t.n >= 8 && Date.now() < t.until) return res.status(429).json({ error: "Too many attempts. Please wait 10 minutes." });
  const no = (why) => { examTries.set(tk, { n: t.n + 1, until: Date.now() + 600000 }); res.status(401).json({ error: why }); };
  let s = (await list("school_roster")).find((x) => String(x.id).toLowerCase() === id.toLowerCase());
  if (!s) {
    const a = await Student.findOne({ bform: id, deleted: { $ne: true } }).lean(); // abhi abhi admission hua ho
    if (a) s = { key: a.bform, name: a.student, father: a.father, cls: a.cls, roll: "-" };
  }
  if (!s) return no(`ID ${id} is not in the school database. The Manager should log in once to upload the student list.`);
  const all = await list("school_online");
  const mine = all.filter((e) => e.status === "live" && e.cls === s.cls);
  if (!mine.length) return no(`No live exam in the database for class ${s.cls}. Exams saved: ${all.length}.`);
  const exam = mine.find((e) => examPassword(e.id, s.key, e.salt) === pw);
  if (!exam) return no("The password does not match this student's live exam.");
  if (await done(String(exam.id), s.key)) return res.status(403).json({ error: `You have already submitted the ${exam.subject} paper.` });
  const sid = { examId: String(exam.id), studentKey: s.key };
  const session = await Session.findOne(sid).lean();
  if (session?.blocked) return res.status(403).json({ error: "The Manager has stopped your paper. Ask the Manager to turn it on." });
  const left = timeLeft(exam, session);
  if (left <= 0) return res.status(403).json({ error: `The ${exam.subject} exam is on ${exam.date} at ${exam.start} for ${exam.minutes} minutes.` });
  await Session.updateOne(sid, { name: s.name, cls: s.cls, roll: String(s.roll ?? ""), seenAt: new Date(), endsAt: new Date(Date.now() + left * 1000) }, { upsert: true });
  const { salt, ...safe } = exam; // salt student ko kabhi nahi jata
  res.json({
    exam: { ...safe, questions: exam.questions.map(({ answer, ...q }) => q) }, // sahi jawab student ko nahi jata
    student: s, seconds: left, draft: session?.draft || null,
    token: jwt.sign({ examId: String(exam.id), key: s.key }, examSecret(), { expiresIn: "12h" }),
  });
}));

r.post("/exam-submit", wrap(async (req, res) => {
  let who;
  try { who = jwt.verify(req.body.token, examSecret()); } catch { return res.status(401).json({ error: "Exam time is over." }); }
  const exam = (await list("school_online")).find((e) => String(e.id) === who.examId);
  if (!exam) return res.status(404).json({ error: "Exam not found." });
  if (await done(who.examId, who.key)) return res.json({ ok: true });
  const id = { examId: who.examId, studentKey: who.key };
  const session = await Session.findOne(id).lean();
  const stop = stopped(exam, session);
  if (stop) return res.status(423).json({ error: stop });
  if (session?.endsAt && Date.now() > session.endsAt.getTime() + 600000) return res.status(401).json({ error: "Exam time is over." });
  const answers = Object.fromEntries(Object.entries(req.body.answers || {}).filter(([, v]) => String(v).trim()));
  const mcq = { got: 0, max: 0 };
  exam.questions.forEach((q, i) => {
    if (q.type !== "mcq") return;
    mcq.max += Number(q.marks);
    if (answers[i] === q.options[q.answer]) mcq.got += Number(q.marks);
  });
  await Sub.create({ examId: who.examId, studentKey: who.key, data: { id: Date.now(), examId: exam.id, studentKey: who.key, answers, at: new Date().toISOString(), mcq, written: {}, checked: !exam.questions.some((q) => q.type === "written") } });
  res.json({ ok: true });
}));

const teacherTries = new Map(); // 5 ghalat koshish, phir 15 minute
r.post("/teacher-login", wrap(async (req, res) => {
  const tk = `${req.ip}:${String(req.body.id || "").trim()}`, rec = teacherTries.get(tk) || { n: 0, until: 0 };
  if (rec.n >= 5 && Date.now() < rec.until) return res.status(429).json({ error: "Too many attempts. Please try again in 15 minutes." });
  const t = await Teacher.findOne({ id: String(req.body.id || "").trim() }).select("+passwordHash");
  const ok = t && !t.blocked && !t.deleted && (await bcrypt.compare(String(req.body.password || ""), t.passwordHash));
  if (!ok) {
    teacherTries.set(tk, { n: rec.n + 1, until: Date.now() + 15 * 60 * 1000 });
    return res.status(401).json({ error: "Wrong ID or password." });
  }
  teacherTries.delete(tk);
  await Teacher.updateOne({ id: t.id }, { seenAt: new Date(), away: false });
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

// Online status: teacher ki app har 30 second me ping karti hai
r.post("/ping", only("teacher"), wrap(async (req, res) => {
  await Teacher.updateOne({ id: req.user.id }, { seenAt: new Date(), away: false });
  res.json({ ok: true });
}));
r.post("/offline", only("teacher"), wrap(async (req, res) => {
  await Teacher.updateOne({ id: req.user.id }, { seenAt: new Date(), away: true });
  res.json({ ok: true });
}));
r.get("/online-teachers", only("manager"), wrap(async (req, res) => {
  const list = await Teacher.find({}, "id +seenAt +away").lean();
  res.json(list.map((t) => ({ id: t.id, seenAt: t.seenAt || null, online: !t.away && !!t.seenAt && Date.now() - t.seenAt < 150000 })));
}));

// Manager: exam me kaun hai, kisi ka paper rokna ya chalu karna
r.get("/exam-live/:examId", only("manager"), wrap(async (req, res) => {
  const examId = String(req.params.examId);
  const [sessions, subs] = await Promise.all([Session.find({ examId }).lean(), Sub.find({ examId }, "studentKey").lean()]);
  const sent = new Set([...subs.map((x) => x.studentKey), ...(await list("school_onlinesub")).filter((x) => String(x.examId) === examId).map((x) => x.studentKey)]);
  const rows = Object.fromEntries(sessions.map((s) => [s.studentKey, {
    blocked: !!s.blocked, online: !!s.seenAt && Date.now() - s.seenAt < 30000, started: !!s.seenAt,
    attempted: Object.values(s.draft?.saved || {}).filter(Boolean).length,
  }]));
  sent.forEach((k) => { rows[k] = { ...rows[k], submitted: true }; });
  res.json(rows);
}));
r.post("/exam-live", only("manager"), wrap(async (req, res) => {
  const examId = String(req.body.examId || ""), studentKey = String(req.body.studentKey || "");
  const minutes = Math.min(300, Math.floor(Number(req.body.minutes)));
  if (!examId || !studentKey) return res.status(400).json({ error: "Bad request" });
  if (!req.body.stop && !(minutes > 0)) return res.status(400).json({ error: "Enter the minutes." });
  await Session.updateOne({ examId, studentKey }, req.body.stop ? { blocked: true } : { blocked: false, until: new Date(Date.now() + minutes * 60000) }, { upsert: true });
  res.json({ ok: true });
}));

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
r.get("/store", only("manager", "reception", "teacher"), wrap(async (req, res) => {
  const all = await Store.find({}, "key value -_id").lean();
  // students ke jama kiye hue paper bhi shamil karo
  const subs = await Sub.find().lean();
  if (subs.length) {
    let row = all.find((x) => x.key === "school_onlinesub");
    if (!row) all.push((row = { key: "school_onlinesub", value: "[]" }));
    const have = JSON.parse(row.value);
    const seen = new Set(have.map((x) => `${x.examId}|${x.studentKey}`));
    row.value = JSON.stringify([...have, ...subs.map((x) => x.data).filter((x) => !seen.has(`${x.examId}|${x.studentKey}`))]);
  }
  // teacher ko parents ka CNIC aur fees wala data nahi jata
  res.json(req.user.role === "teacher" ? all.filter((x) => !TEACHER_HIDDEN.includes(x.key)) : all);
}));
// Kisi aur ke save kiye hue data par sirf apni tabdeeli lagao
const idOf = (x) => x?.id ?? (x?.examId && x?.studentKey ? `${x.examId}|${x.studentKey}` : x?.key);
function apply(root, { path, value, del, front }, i = 0) {
  if (i === path.length) return value;
  const p = path[i], last = i === path.length - 1;
  if (typeof p === "object") {
    const list = Array.isArray(root) ? [...root] : [];
    const n = list.findIndex((x) => String(idOf(x)) === p.id);
    if (last && del) { if (n >= 0) list.splice(n, 1); }
    else if (n >= 0) list[n] = apply(list[n], { path, value, del, front }, i + 1);
    else if (last) front ? list.unshift(value) : list.push(value);
    return list;
  }
  if (p === "__proto__") return root;
  const obj = root && typeof root === "object" ? { ...root } : {};
  if (last && del) delete obj[p];
  else obj[p] = apply(obj[p], { path, value, del, front }, i + 1);
  return obj;
}
r.patch("/store/:key", only("manager", "reception", "teacher"), wrap(async (req, res) => {
  const { key } = req.params;
  if (req.user.role === "teacher" && !TEACHER_KEYS.includes(key)) return res.status(403).json({ error: "Not allowed" });
  if (!Array.isArray(req.body.ops)) return res.status(400).json({ error: "Bad request" });
  for (let attempt = 0; attempt < 8; attempt++) {
    const row = await Store.findOne({ key }).lean();
    let data = row ? JSON.parse(row.value) : undefined;
    for (const op of req.body.ops) data = apply(data, op);
    const value = JSON.stringify(data);
    if (!row) {
      try { await Store.create({ key, value }); return res.json({ ok: true }); }
      catch (e) { if (e.code !== 11000) throw e; continue; }
    }
    // beech me kisi aur ne save kiya ho to dobara koshish
    const done = await Store.updateOne({ key, value: row.value }, { value });
    if (done.matchedCount) return res.json({ ok: true });
  }
  res.status(409).json({ error: "Busy, please save again" });
}));
r.put("/store/:key", only("manager", "reception", "teacher"), wrap(async (req, res) => {
  const { key } = req.params;
  if (req.user.role === "teacher" && !TEACHER_KEYS.includes(key)) return res.status(403).json({ error: "Not allowed" });
  await Store.updateOne({ key }, { value: String(req.body.value) }, { upsert: true });
  res.json({ ok: true });
}));

crud("/students", Student, ["manager", "reception", "teacher"], ["manager", "reception"]);
crud("/teachers", Teacher, ["manager", "reception"], ["manager"]);

export default r;
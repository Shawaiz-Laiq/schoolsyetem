import { Router } from "express";
import bcrypt from "bcryptjs";
import { randomInt } from "crypto";
import jwt from "jsonwebtoken";
import * as M from "./models.js";
import { staffSecret } from "./school.js";
import { changeDetails, sendMail } from "./details.js";

const r = Router();
const wrap = (fn) => (req, res, next) => fn(req, res).catch(next);
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => k in o).map((k) => [k, o[k]]));
const fmt = (d) => new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
const fmtLong = (d) => new Date(d).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri"];
const PERIODS = [["P1", "8:00"], ["P2", "8:45"], ["P3", "9:30"], ["P4", "10:15"], ["P5", "11:15"], ["P6", "12:00"], ["P7", "12:45"]];

// ---------- Manager aur Reception login ----------
// Password code me nahi, server ke environment variables me hain
const staffTries = new Map(); // 5 ghalat koshish, phir 15 minute intezar
r.post("/staff/login", wrap(async (req, res) => {
  const role = req.body.role === "reception" ? "RECEPTION" : "MANAGER";
  const rec = staffTries.get(req.ip) || { n: 0, until: 0 };
  if (rec.n >= 5 && Date.now() < rec.until) return res.status(429).json({ error: "Too many attempts. Please try again in 15 minutes." });
  const id = process.env[`${role}_ID`], password = process.env[`${role}_PASSWORD`];
  if (!id || !password) return res.status(500).json({ error: `${role}_ID and ${role}_PASSWORD are not set on the server.` });
  if (req.body.id !== id || req.body.password !== password) {
    staffTries.set(req.ip, { n: rec.n + 1, until: Date.now() + 15 * 60 * 1000 });
    return res.status(401).json({ error: "Wrong ID or password." });
  }
  staffTries.delete(req.ip);
  res.json({ ok: true, token: jwt.sign({ role: role.toLowerCase() }, staffSecret(), { expiresIn: "12h" }) });
}));

// ---------- Login ----------
// Parents cannot sign up. The school creates their login (see POST /api/admin/parents).
// Har student ka apna data: schoolKey se, sirf naam se nahi
const shareOf = (s) => (s.schoolKey ? { schoolKey: s.schoolKey } : { name: s.name, className: s.className, schoolKey: null });
const attempts = new Map(); // simple protection: 5 wrong tries, then wait 15 minutes
r.post("/auth/login", wrap(async (req, res) => {
  const loginId = String(req.body.loginId || "").toLowerCase().trim();
  const password = String(req.body.password || "");
  const key = `${req.ip}:${loginId}`;
  const rec = attempts.get(key) || { n: 0, until: 0 };
  if (rec.n >= 5 && Date.now() < rec.until) {
    return res.status(429).json({ error: "Too many attempts. Please try again in 15 minutes." });
  }

  const parent = await M.Parent.findOne({ loginId }).select("+passwordHash");
  const ok = parent && (await bcrypt.compare(password, parent.passwordHash));
  if (!ok) {
    attempts.set(key, { n: rec.n + 1, until: Date.now() + 15 * 60 * 1000 });
    return res.status(401).json({ error: "Wrong login ID or password" });
  }
  attempts.delete(key);
  await M.Parent.updateOne({ _id: parent._id }, { seenAt: new Date(), away: false });

  const students = await M.Student.find({ parent: parent._id }).select("name className parent schoolKey");
  // Dashboard login ke saath hi bhej do, taake app ko dobara request na karni pare
  const dashboard = students[0] ? await buildDashboard(students[0]).catch((e) => (console.error(e), null)) : null;
  const token = jwt.sign({ id: parent._id }, process.env.JWT_SECRET, { expiresIn: "12h" });
  res.json({ token, parent: parent.name, students: students.map((s) => ({ _id: s._id, name: s.name, className: s.className })), dashboard });
}));

// Every parent route needs a valid token ...
const auth = (req, res, next) => {
  try {
    const token = (req.get("authorization") || "").replace("Bearer ", "");
    req.parentId = jwt.verify(token, process.env.JWT_SECRET).id;
    next();
  } catch {
    res.status(401).json({ error: "Please log in" });
  }
};
// ... and the student must belong to the logged-in parent
const mine = async (req, res, next) => {
  try {
    req.student = await M.Student.findOne({ _id: req.params.studentId, parent: req.parentId });
    req.student ? next() : res.status(404).json({ error: "Student not found" });
  } catch (err) {
    next(err);
  }
};

// Online status: parent app har 45 second me ping karti hai
const seen = (away) => wrap(async (req, res) => {
  await M.Parent.updateOne({ _id: req.parentId }, { seenAt: new Date(), away });
  res.json({ ok: true });
});
r.post("/ping", auth, seen(false));
r.post("/offline", auth, seen(true));

// ---------- Parent app: everything the dashboard needs in one call ----------
async function buildDashboard(student) {
  const sid = student._id;

  const [parent, att, payments, timetable, exams, teachers, complaints, meetings, share, leaves, claims] = await Promise.all([
    M.Parent.findById(student.parent, "name").lean(),
    M.Attendance.aggregate([{ $match: { student: sid } }, { $group: { _id: "$status", n: { $sum: 1 } } }]),
    M.Payment.find({ student: sid }).sort({ date: -1 }),
    M.Timetable.find({ className: student.className }),
    M.Exam.find({ className: student.className }).sort({ date: 1 }),
    M.Teacher.find().sort({ name: 1 }),
    M.Complaint.find({ student: sid }).sort({ date: -1 }),
    M.Meeting.find({ student: sid }).sort({ date: -1 }),
    M.Share.findOne(shareOf(student)).lean(),
    M.Leave.find({ student: sid }).sort({ _id: -1 }).limit(20).lean(),
    M.PayClaim.find({ student: sid }).sort({ _id: -1 }).limit(10).lean(),
  ]);

  const count = (s) => att.find((a) => a._id === s)?.n || 0;
  const nextDue = payments.filter((p) => p.status === "Unpaid").sort((a, b) => a.date - b.date)[0];

  return {
    share: share || {},
    leaves,
    claims,
    parent: parent?.name,
    student: { name: student.name, className: student.className },
    attendance: { present: count("present"), absent: count("absent"), leave: count("leave") },
    fee: nextDue
      ? { title: nextDue.title, amount: nextDue.amount, due: fmt(nextDue.date), status: "Unpaid" }
      : { title: "No pending fee", amount: 0, due: "-", status: "Paid" },
    periods: PERIODS,
    timetable: Object.fromEntries(DAYS.map((d) => [d, timetable.find((t) => t.day === d)?.subjects || []])),
    subjects: [...new Set(timetable.flatMap((t) => t.subjects))],
    exams: exams.map((e) => [e.subject, fmtLong(e.date), e.time]),
    teachers: teachers.map((t) => `${t.name} (${t.subject})`),
    complaints: complaints.map((c) => ({ _id: c._id, by: c.by, name: c.name, date: fmt(c.date), text: c.text, status: c.status, reply: c.reply })),
    payments: payments.map((p) => ({ _id: p._id, date: fmt(p.date), title: p.title, method: p.method, amount: p.amount, status: p.status })),
    meetings: meetings.map((m) => ({ _id: m._id, teacher: m.teacher, date: m.date, time: m.time, status: m.status })),
  };
}

r.get("/dashboard/:studentId", auth, mine, wrap(async (req, res) => {
  res.json(await buildDashboard(req.student));
}));

// ---------- Parent app: forms ----------
const create = (Model, fields, extra = {}) => wrap(async (req, res) => {
  const doc = await Model.create({ ...pick(req.body, fields), ...extra, student: req.params.studentId });
  res.status(201).json(doc);
});
r.get("/share/:studentId", auth, mine, wrap(async (req, res) => {
  res.json((await M.Share.findOne(shareOf(req.student)).lean()) || {});
}));

const recheckOpen = wrap(async (req, res, next) => {
  const doc = await M.Share.findOne(shareOf(req.student)).lean();
  if (!doc?.recheckOpen) return res.status(403).json({ error: "Paper rechecking is closed" });
  next();
});
r.get("/leaves/:studentId", auth, mine, wrap(async (req, res) => {
  res.json(await M.Leave.find({ student: req.student._id }).sort({ _id: -1 }).limit(20));
}));

const validLeave = (req, res, next) => (req.body.from && req.body.to && req.body.from <= req.body.to ? next() : res.status(400).json({ error: "The To date cannot be before the From date." }));
r.post("/students/:studentId/leave", auth, mine, validLeave, create(M.Leave, ["from", "to", "reason"]));
r.post("/students/:studentId/payclaims", auth, mine, wrap(async (req, res) => {
  const txn = String(req.body.txn || "").trim().toUpperCase();
  const amount = Number(req.body.amount);
  const items = Array.isArray(req.body.items) ? req.body.items.map(String).slice(0, 60) : [];
  if (txn.length < 4 || txn.length > 40 || !(amount > 0) || !items.length) return res.status(400).json({ error: "Enter a valid transaction ID." });
  if (await M.PayClaim.exists({ student: req.student._id, status: "Pending" })) return res.status(409).json({ error: "A payment is already waiting for the school to check it." });
  if (await M.PayClaim.exists({ txn, status: { $ne: "Rejected" } })) return res.status(409).json({ error: "This transaction ID has already been used." });
  await M.PayClaim.create({ student: req.student._id, method: String(req.body.method || "").slice(0, 20), txn, amount, items });
  res.status(201).json({ ok: true });
}));
r.post("/students/:studentId/recheck", auth, mine, recheckOpen, create(M.Recheck, ["subject", "reason"]));
r.post("/students/:studentId/meetings", auth, mine, create(M.Meeting, ["teacher", "date", "time", "reason"]));
r.post("/students/:studentId/complaints", auth, mine, create(M.Complaint, ["name", "text"], { by: "you" }));

// ---------- Nightly update (school/admin) ----------
// Send header:  x-admin-key: <ADMIN_KEY from .env>
const COLLECTIONS = {
  attendance: M.Attendance, payments: M.Payment, exams: M.Exam, timetable: M.Timetable,
  complaints: M.Complaint, meetings: M.Meeting, leaves: M.Leave, rechecks: M.Recheck, payclaims: M.PayClaim, teachers: M.Teacher, students: M.Student,
};
r.use("/admin", (req, res, next) =>
  process.env.ADMIN_KEY && req.get("x-admin-key") === process.env.ADMIN_KEY
    ? next()
    : res.status(401).json({ error: "Admin key required" }));

// Create a parent login. The password is hashed before it is saved.
r.post("/admin/parents", wrap(async (req, res) => {
  const { name, email, phone, loginId, password } = req.body;
  if (!name || !loginId || !password || password.length < 8) {
    return res.status(400).json({ error: "name, loginId and a password of at least 8 characters are required" });
  }
  const parent = await M.Parent.create({
    name, email, phone,
    loginId: String(loginId).toLowerCase().trim(),
    passwordHash: await bcrypt.hash(password, 10),
  });
  res.status(201).json({ _id: parent._id, loginId: parent.loginId });
}));

// Manager: parent IDs ki list (password ya hash kabhi nahi bheja jata)
r.get("/admin/parent-logins", wrap(async (req, res) => {
  res.json(await M.Parent.find({}, "loginId name phone").sort({ loginId: 1 }));
}));

// Manager: kaun sa parent online hai aur aakhri baar kab tha
r.get("/admin/parent-online", wrap(async (req, res) => {
  const list = await M.Parent.find({}, "loginId name phone +seenAt +away").sort({ seenAt: -1 }).lean();
  res.json(list.map((p) => ({ _id: p._id, loginId: p.loginId, name: p.name, phone: p.phone, seenAt: p.seenAt || null, online: !p.away && !!p.seenAt && Date.now() - p.seenAt < 150000 })));
}));

// Manager: naya password set karna
r.patch("/admin/parent-logins/:id/password", wrap(async (req, res) => {
  const password = String(req.body.password || "");
  if (password.length < 8) return res.status(400).json({ error: "Password must be at least 8 characters" });
  const parent = await M.Parent.findByIdAndUpdate(req.params.id, { passwordHash: await bcrypt.hash(password, 10) });
  if (!parent) return res.status(404).json({ error: "Parent not found" });
  res.json({ ok: true });
}));

// Manager: parent ko delete karo, us ke bache aur un ka parent app wala data bhi
r.delete("/admin/parent-logins/:id", wrap(async (req, res) => {
  const parent = await M.Parent.findById(req.params.id);
  if (!parent) return res.status(404).json({ error: "Parent not found" });
  const kids = await M.Student.find({ parent: parent._id });
  const ids = kids.map((k) => k._id);
  await Promise.all([M.Attendance, M.Payment, M.Complaint, M.Meeting, M.Leave, M.Recheck, M.PayClaim].map((Model) => Model.deleteMany({ student: { $in: ids } })));
  if (kids.length) await M.Share.deleteMany({ $or: kids.map(shareOf) });
  await M.Student.deleteMany({ parent: parent._id });
  await parent.deleteOne();
  res.json({ ok: true });
}));

// Manager: chuni hui cheezein bhejo. Jo nahi bheji wo purani hi rehti hain.
r.put("/admin/share", wrap(async (req, res) => {
  const FIELDS = ["attendance", "examTable", "testTable", "monthlyTest", "exam", "online", "recheckOpen", "classTable", "admit", "progress", "info", "photo", "teachers", "fees", "message"];
  const missing = [], ops = [];
  const list = (req.body.students || []).map((body) => ({ body, who: { name: String(body.name), className: String(body.className) } }));
  // Saare students ek hi query me check karo
  const found = list.length ? await M.Student.find({ $or: [{ schoolKey: { $in: list.map((x) => String(x.body.schoolKey || "")).filter(Boolean) } }, { name: { $in: list.map((x) => x.who.name) } }] }, "name className schoolKey").lean() : [];
  for (const { body, who } of list) {
    const id = String(body.schoolKey || "");
    const linked = id && found.some((s) => s.schoolKey === id);
    // Purana record (bina schoolKey): sirf tab, jab is naam aur class ka aik hi student ho
    const old = found.filter((s) => !s.schoolKey && s.name === who.name && s.className === who.className);
    if (!linked && old.length !== 1) { missing.push(`${who.name} (${who.className})`); continue; }
    const filter = linked ? { schoolKey: id } : { ...who, schoolKey: null };
    // null ka matlab: parent app se hata do
    const set = linked ? { ...who } : {}, unset = {};
    FIELDS.filter((f) => f in body).forEach((f) => (body[f] === null ? (unset[f] = 1) : (set[f] = body[f])));
    const update = { $set: { ...set, sentOn: new Date() } };
    if (Object.keys(unset).length) update.$unset = unset;
    // pichle 20 messages bhi rakho, naya sab se upar
    if (body.message) update.$push = { messages: { $each: [body.message], $position: 0, $slice: 20 } };
    ops.push({ updateOne: { filter, update, upsert: true } });
  }
  if (ops.length) await M.Share.bulkWrite(ops); // sab ek saath save
  res.json({ sent: ops.length, missing });
}));

// Manager: har student ke liye abhi kya ON hai (sirf naam, data nahi)
// Ye "/admin/:collection" se upar rehna zaroori hai
r.get("/admin/share", wrap(async (req, res) => {
  const FIELDS = ["attendance", "examTable", "testTable", "monthlyTest", "exam", "online", "recheckOpen", "classTable", "admit", "progress", "info", "photo", "teachers", "fees", "message"];
  // Bara data (photo, attendance) download kiye baghair sirf ON/OFF nikalo
  const docs = await M.Share.aggregate([{ $project: { name: 1, className: 1, schoolKey: 1, ...Object.fromEntries(FIELDS.map((f) => [f, { $and: [`$${f}`] }])) } }]);
  res.json(docs.map((d) => ({ schoolKey: d.schoolKey, name: d.name, className: d.className, on: FIELDS.filter((f) => d[f]) })));
}));

// Parent ki password / details requests ("/admin/:collection" se upar rehna zaroori hai)
r.get("/admin/account-requests", wrap(async (req, res) => {
  res.json(await M.AccountRequest.find().sort({ _id: -1 }).limit(100));
}));

r.patch("/admin/account-requests/:id", wrap(async (req, res) => {
  const item = await M.AccountRequest.findById(req.params.id).select("+passwordHash");
  if (!item || item.status !== "Pending") return res.status(404).json({ error: "Request not found or already closed." });
  let tempPassword;

  if (req.body.status === "Rejected") {
    item.status = "Rejected";
  } else {
    const parent = item.type === "password"
      ? await M.Parent.findOne({ loginId: String(req.body.pid || "").toLowerCase().trim() })
      : await M.Parent.findById(item.parent);
    if (!parent) return res.status(404).json({ error: "Parent ID not found." });
    if (item.type === "password") {
      // parent ne password nahi likha to naya banao (sirf aik dafa Manager ko milta hai)
      if (!item.passwordHash) tempPassword = Array.from({ length: 10 }, () => "abcdefghjkmnpqrstuvwxyz23456789"[randomInt(31)]).join("");
      await M.Parent.updateOne({ _id: parent._id }, { passwordHash: item.passwordHash || (await bcrypt.hash(tempPassword, 10)) });
      item.pid = parent.loginId;
      item.parent = parent._id;
    } else {
      try { await changeDetails(item); }
      catch (e) { if (e.status) return res.status(e.status).json({ error: e.message }); throw e; }
    }
    item.status = "Done";
  }
  item.passwordHash = undefined;
  await item.save();
  res.json({ ok: true, pid: item.pid, tempPassword });
}));

// Manager: request wale parent ko app ke andar se mail (ye bhi "/admin/:collection" se upar)
r.post("/admin/account-requests/:id/mail", wrap(async (req, res) => {
  const item = await M.AccountRequest.findById(req.params.id);
  if (!item || item.status !== "Done") return res.status(404).json({ error: "Change the details first." });
  if (item.mailCount >= 3) return res.status(429).json({ error: "Mail limit reached for this request." });
  try { await sendMail(req.body); }
  catch (e) { if (e.status) return res.status(e.status).json({ error: e.message }); throw e; }
  item.mailCount = (item.mailCount || 0) + 1;
  item.mailedAt = new Date();
  await item.save();
  res.json({ ok: true });
}));

// Read records, e.g. GET /api/admin/complaints?by=you  (what parents submitted)
r.get("/admin/:collection", wrap(async (req, res) => {
  const Model = COLLECTIONS[req.params.collection];
  if (!Model) return res.status(404).json({ error: "Unknown collection" });
  const filter = Object.fromEntries(Object.entries(req.query).filter(([, v]) => typeof v === "string"));
  const query = Model.find(filter).sort({ _id: -1 }).limit(200);
  if (["leaves", "complaints", "meetings", "rechecks", "payclaims"].includes(req.params.collection)) query.populate("student", "name className schoolKey");
  res.json(await query);
}));

// Add one record or an array of records, e.g. the whole class attendance for today
r.post("/admin/:collection", wrap(async (req, res) => {
  const Model = COLLECTIONS[req.params.collection];
  if (!Model) return res.status(404).json({ error: "Unknown collection" });
  const docs = await Model.insertMany(Array.isArray(req.body) ? req.body : [req.body]);
  res.status(201).json({ inserted: docs.length });
}));

// Change one record, e.g. mark a fee Paid or confirm a meeting
r.patch("/admin/:collection/:id", wrap(async (req, res) => {
  const Model = COLLECTIONS[req.params.collection];
  if (!Model) return res.status(404).json({ error: "Unknown collection" });
  const doc = await Model.findByIdAndUpdate(req.params.id, req.body, { new: true, runValidators: true });
  doc ? res.json(doc) : res.status(404).json({ error: "Record not found" });
}));

export default r;

// Manager ke "Change details" aur "Send mail" ka kaam
import nodemailer from "nodemailer";
import * as M from "./models.js";
import { Student, Store } from "./school.js";

const MAIL_USER = process.env.MAIL_USER || "creater.4555@gmail.com";
const EMAIL = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;
const CNIC = /^\d{5}-\d{7}-\d$/;

const bad = (message, status = 409) => Object.assign(new Error(message), { status });
const digits = (v) => String(v || "").replace(/\D/g, "");
const same = (a, b) => String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();

// request me likha naam -> school database ka field. family = sab behan bhaiyon me badlo
const RULES = [
  [/cnic/i, "cnic", true],
  [/e-?mail/i, "parentEmail", true],
  [/phone|mobile/i, "phone", true],
  [/father.*(job|occupation)|^occupation/i, "job", true],
  [/father.*name/i, "father", true],
  [/mother.*name/i, "mother", true],
  [/address/i, "address", true],
  [/^(student|child)?\s*name$|student.*name/i, "student", false],
  [/date of birth|^dob$/i, "dob", false],
];

export async function changeDetails(item) {
  const changes = (item.changes || []).map((c) => {
    const rule = RULES.find(([re]) => re.test(c.field));
    if (!rule) throw bad(`"${c.field}" cannot be changed automatically. Change it in Manage Students, or reject this request.`);
    const value = String(c.new || "").trim();
    if (!value) throw bad(`New ${c.field} is empty.`, 400);
    return { key: rule[1], family: rule[2], value };
  });
  if (!changes.length) throw bad("This request has no changes.", 400);
  const next = Object.fromEntries(changes.map((c) => [c.key, c.value]));
  if (next.cnic && !CNIC.test(next.cnic)) throw bad("CNIC format must be 12345-1234567-1.", 400);
  if (next.parentEmail && !EMAIL.test(next.parentEmail)) throw bad("The new email is not a correct email address.", 400);

  const parent = await M.Parent.findById(item.parent);
  if (!parent) throw bad("Parent ID not found.", 404);
  const linked = await M.Student.find({ parent: parent._id });
  const all = await Student.find({ deleted: { $ne: true } }).lean();

  // is parent ke bache: parent app se jude hue, aur un ke CNIC wale
  const keys = new Set(linked.map((s) => s.schoolKey).filter(Boolean));
  const mine = all.filter((s) => keys.has(s.bform));
  if (!mine.length) throw bad("This parent's children were not found in the school database. Change the record in Manage Students.", 404);
  const cnics = new Set(mine.map((s) => digits(s.cnic)).filter(Boolean));
  const family = all.filter((s) => keys.has(s.bform) || cnics.has(digits(s.cnic)));
  const ids = new Set(family.map((s) => String(s._id)));
  const others = all.filter((s) => !ids.has(String(s._id)));

  // CNIC ya email kisi aur ke paas ho to kuch bhi change na ho
  const row = await Store.findOne({ key: "school_parents" }).lean();
  let saved = [];
  try { saved = JSON.parse(row?.value || "[]"); } catch { /* khali */ }
  const isMine = (p) => cnics.has(digits(p.cnic));
  if (next.cnic) {
    const owner = others.find((s) => digits(s.cnic) === digits(next.cnic))
      || saved.find((p) => !isMine(p) && digits(p.cnic) === digits(next.cnic));
    if (owner) throw bad(`This CNIC is already given to another parent (${owner.father}). Nothing was changed.`);
  }
  if (next.parentEmail) {
    const owner = others.find((s) => same(s.parentEmail, next.parentEmail))
      || saved.find((p) => !isMine(p) && same(p.parentEmail, next.parentEmail));
    const account = (await M.Parent.find({ _id: { $ne: parent._id } }, "name email").lean()).find((p) => same(p.email, next.parentEmail));
    if (owner || account) throw bad(`This email is already given to another parent (${owner?.father || account.name}). Nothing was changed.`);
  }

  // student wali cheez (naam, date of birth) sirf usi bache ki
  let one = [];
  if (changes.some((c) => !c.family)) {
    const named = String(item.students || "").toLowerCase();
    one = family.length === 1 ? family : family.filter((s) => named.includes(s.student.toLowerCase()));
    if (one.length !== 1) throw bad("Could not tell which child this is for. Change it in Manage Students.");
  }

  // 1. school record
  const shared = Object.fromEntries(changes.filter((c) => c.family).map((c) => [c.key, c.value]));
  if (Object.keys(shared).length) await Student.updateMany({ _id: { $in: family.map((s) => s._id) } }, { $set: shared });
  const own = Object.fromEntries(changes.filter((c) => !c.family).map((c) => [c.key, c.value]));
  if (one.length && Object.keys(own).length) await Student.updateOne({ _id: one[0]._id }, { $set: own });
  if (row && saved.some(isMine)) {
    await Store.updateOne({ key: "school_parents" }, { value: JSON.stringify(saved.map((p) => (isMine(p) ? { ...p, ...shared } : p))) });
  }

  // 2. parent app
  const account = {};
  if (next.father) account.name = next.father;
  if (next.phone) account.phone = next.phone;
  if (next.parentEmail) account.email = next.parentEmail;
  if (Object.keys(account).length) await M.Parent.updateOne({ _id: parent._id }, account);
  if (next.student) await M.Student.updateOne({ parent: parent._id, schoolKey: one[0].bform }, { name: next.student });
}

let transport;
export async function sendMail({ to, subject, body }) {
  to = String(to || "").trim();
  subject = String(subject || "").replace(/[\r\n]+/g, " ").trim().slice(0, 200);
  body = String(body || "").trim().slice(0, 10000);
  if (!EMAIL.test(to)) throw bad("Write one correct email address in To.", 400);
  if (!subject || !body) throw bad("Subject and message cannot be empty.", 400);
  if (!process.env.MAIL_PASS) throw bad("MAIL_PASS is not set on the server.", 500);
  transport ||= nodemailer.createTransport({
    host: "smtp.gmail.com", port: 465, secure: true,
    auth: { user: MAIL_USER, pass: process.env.MAIL_PASS.replace(/\s/g, "") },
  });
  try {
    await transport.sendMail({ from: { name: "School Manager", address: MAIL_USER }, to, subject, text: body });
  } catch (e) {
    console.error("Mail:", e.message);
    throw bad(e.code === "EAUTH" ? "Gmail did not accept the app password. Check MAIL_PASS." : "Mail could not be sent. Please try again.", 502);
  }
}

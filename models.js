import mongoose from "mongoose";
const { Schema, model } = mongoose;
const ref = (name) => ({ type: Schema.Types.ObjectId, ref: name, required: true });

export const Parent = model("Parent", new Schema({
  name: String,
  phone: String,
  email: String, // used later for password reset
  loginId: { type: String, required: true, unique: true, lowercase: true, trim: true },
  passwordHash: { type: String, required: true, select: false }, // never the plain password
  seenAt: { type: Date, select: false }, // online status
  away: { type: Boolean, select: false },
}));
const student = new Schema({ name: String, className: String, schoolKey: String, parent: ref("Parent") });
student.index({ parent: 1 });
student.index({ schoolKey: 1 });
student.index({ name: 1, className: 1 });
export const Student = model("Student", student);
export const Teacher = model("Teacher", new Schema({ name: String, subject: String }));

// One record per student per school day (this is what you upload every night)
const attendance = new Schema({
  student: ref("Student"),
  date: { type: Date, required: true },
  status: { type: String, enum: ["present", "absent", "leave"], required: true },
});
attendance.index({ student: 1, date: 1 }, { unique: true });
export const Attendance = model("Attendance", attendance);

// date = paid date for "Paid", due date for "Unpaid"
const PaymentSchema = new Schema({
  student: ref("Student"),
  title: String,
  amount: Number,
  method: { type: String, default: "-" },
  status: { type: String, enum: ["Paid", "Unpaid"], default: "Unpaid" },
  date: Date,
});
PaymentSchema.index({ student: 1, date: -1 });
export const Payment = model("Payment", PaymentSchema);

const TimetableSchema = new Schema({ className: String, day: String, subjects: [String] });
TimetableSchema.index({ className: 1 });
export const Timetable = model("Timetable", TimetableSchema);
const ExamSchema = new Schema({ className: String, subject: String, date: Date, time: String });
ExamSchema.index({ className: 1, date: 1 });
export const Exam = model("Exam", ExamSchema);

const ComplaintSchema = new Schema({
  student: ref("Student"),
  by: { type: String, enum: ["teacher", "you"], default: "you" },
  name: String, // teacher name
  text: { type: String, required: true },
  date: { type: Date, default: Date.now },
  status: { type: String, default: "Sent" },
  reply: String, // teacher ka jawab (Manager bhejta hai)
});
ComplaintSchema.index({ student: 1, date: -1 });
export const Complaint = model("Complaint", ComplaintSchema);

const MeetingSchema = new Schema({
  student: ref("Student"),
  teacher: String,
  date: String, // YYYY-MM-DD
  time: String,
  reason: String,
  status: { type: String, default: "Requested" },
});
MeetingSchema.index({ student: 1, date: -1 });
export const Meeting = model("Meeting", MeetingSchema);

const LeaveSchema = new Schema({
  student: ref("Student"),
  from: Date, to: Date, reason: String,
  status: { type: String, default: "Pending" },
});
LeaveSchema.index({ student: 1 });
export const Leave = model("Leave", LeaveSchema);

export const Recheck = model("Recheck", new Schema({
  student: ref("Student"),
  subject: String, reason: String,
  status: { type: String, default: "Pending" },
}));

// Parent ki bheji hui online fee (Manager bank me dekh kar verify karta hai)
export const PayClaim = model("PayClaim", new Schema({
  student: ref("Student"),
  method: String, txn: String, amount: Number, items: [String],
  status: { type: String, default: "Pending" },
  date: { type: Date, default: Date.now },
}));

// Parent ki request: password reset ya details change (Manager dekhta hai)
export const AccountRequest = model("AccountRequest", new Schema({
  type: { type: String, enum: ["password", "details"], required: true },
  parent: { type: Schema.Types.ObjectId, ref: "Parent" },
  pid: String, parentName: String, students: String, email: String, cnic: String,
  target: String, // details: "parent" ya "student"
  passwordHash: { type: String, select: false }, // naya password sirf hash me, Manager bhi nahi dekh sakta
  changes: Schema.Types.Mixed,
  status: { type: String, default: "Pending" },
  mailedAt: Date,
  mailCount: Number,
  date: { type: Date, default: Date.now },
}));

// Manager ne jo student ke parent ko bheja
const ShareSchema = new Schema({ schoolKey: String, name: String, className: String, sentOn: Date, recheckOpen: Boolean, message: Schema.Types.Mixed, messages: { type: Array, default: undefined }, classTable: { type: Array, default: undefined }, admit: Schema.Types.Mixed, info: Schema.Types.Mixed, photo: String, progress: Schema.Types.Mixed, attendance: { type: Array, default: undefined }, examTable: { type: Array, default: undefined }, testTable: { type: Array, default: undefined }, monthlyTest: { type: Array, default: undefined }, exam: { type: Array, default: undefined }, online: { type: Array, default: undefined }, teachers: { type: Array, default: undefined }, fees: Schema.Types.Mixed });
ShareSchema.index({ name: 1, className: 1 });
ShareSchema.index({ schoolKey: 1 });
export const Share = model("Share", ShareSchema);

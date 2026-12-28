// Fills the database with dummy data. Run:  npm run seed   (it clears old data first)
import "dotenv/config";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import * as M from "./models.js";

const PARENT_ID = "665f00000000000000000002";
const STUDENT_ID = "665f00000000000000000001"; // the React app uses this id for now

await mongoose.connect(process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/school_management");
await Promise.all(Object.values(M).map((Model) => Model.deleteMany({})));

await M.Parent.create({
  _id: PARENT_ID,
  name: "Imran Ali",
  phone: "0300-0000000",
  email: "imran@example.com",
  loginId: "imran",
  passwordHash: await bcrypt.hash("Parent@123", 10), // saved hashed, not as plain text
});
await M.Student.create({ _id: STUDENT_ID, name: "Ayesha Imran", className: "8 - Section A", parent: PARENT_ID });
await M.Teacher.insertMany([
  { name: "Ms. Sara", subject: "English" },
  { name: "Mr. Bilal", subject: "Math" },
  { name: "Ms. Hina", subject: "Science" },
]);

// 50 school days (Mon-Fri) going back from today: 46 present, 3 absent, 1 leave
const days = [];
for (let d = new Date(); days.length < 50; d.setDate(d.getDate() - 1)) {
  if (![0, 6].includes(d.getDay())) days.push(new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())));
}
await M.Attendance.insertMany(days.map((date, i) => ({
  student: STUDENT_ID,
  date,
  status: [7, 19, 33].includes(i) ? "absent" : i === 22 ? "leave" : "present",
})));

const day = (s) => new Date(`${s}T00:00:00Z`);
await M.Payment.insertMany([
  { student: STUDENT_ID, title: "Annual charges", amount: 4000, method: "Online", status: "Paid", date: day("2026-10-12") },
  { student: STUDENT_ID, title: "October fee", amount: 8500, method: "At school", status: "Paid", date: day("2026-10-30") },
  { student: STUDENT_ID, title: "November fee", amount: 8500, method: "Online", status: "Paid", date: day("2026-11-28") },
  { student: STUDENT_ID, title: "December fee", amount: 8500, status: "Unpaid", date: day("2026-12-28") },
]);

const week = {
  Mon: ["Math", "English", "Urdu", "Science", "Islamiat", "Social Studies", "Computer"],
  Tue: ["English", "Science", "Math", "Urdu", "Computer", "Islamiat", "Social Studies"],
  Wed: ["Urdu", "Math", "Science", "English", "Social Studies", "Computer", "Islamiat"],
  Thu: ["Science", "Islamiat", "English", "Math", "Urdu", "Computer", "Social Studies"],
  Fri: ["Computer", "Urdu", "Islamiat", "Social Studies", "Math", "English", "Science"],
};
await M.Timetable.insertMany(Object.entries(week).map(([d, subjects]) => ({ className: "8 - Section A", day: d, subjects })));

await M.Exam.insertMany([
  ["Math", "2027-01-05", "9:00 - 11:00"], ["English", "2027-01-06", "9:00 - 11:00"],
  ["Urdu", "2027-01-07", "9:00 - 11:00"], ["Science", "2027-01-08", "9:00 - 11:00"],
  ["Islamiat", "2027-01-11", "9:00 - 10:30"], ["Social Studies", "2027-01-12", "9:00 - 11:00"],
  ["Computer", "2027-01-13", "9:00 - 10:30"],
].map(([subject, d, time]) => ({ className: "8 - Section A", subject, date: day(d), time })));

await M.Complaint.insertMany([
  { student: STUDENT_ID, by: "teacher", name: "Ms. Sara (English)", date: day("2026-12-12"), text: "Homework was not submitted for three days.", status: "Action needed" },
  { student: STUDENT_ID, by: "teacher", name: "Mr. Bilal (Math)", date: day("2026-12-08"), text: "Talking during class, please discuss at home.", status: "Action needed" },
  { student: STUDENT_ID, by: "teacher", name: "Ms. Hina (Science)", date: day("2026-11-20"), text: "Lab file was incomplete.", status: "Resolved" },
  { student: STUDENT_ID, by: "you", name: "Mr. Bilal (Math)", date: day("2026-12-02"), text: "Please explain the last test marking again.", status: "Replied" },
  { student: STUDENT_ID, by: "you", name: "Ms. Sara (English)", date: day("2026-11-15"), text: "Homework load is too high this week.", status: "Resolved" },
]);

await M.Meeting.insertMany([
  { student: STUDENT_ID, teacher: "Ms. Sara (English)", date: "2026-12-26", time: "10:00", reason: "Homework progress", status: "Confirmed" },
  { student: STUDENT_ID, teacher: "Mr. Bilal (Math)", date: "2026-12-28", time: "11:30", reason: "Test marks", status: "Requested" },
]);

console.log("Dummy data added. Parent login -> loginId: imran   password: Parent@123");
await mongoose.disconnect();

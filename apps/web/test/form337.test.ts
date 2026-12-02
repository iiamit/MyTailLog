import { test } from "node:test";
import assert from "node:assert/strict";
import { FORM337_MAX_PAGES, normalizeForm337, flattenForm337, countForm337Pages, extractForm337Sources } from "../src/lib/extraction/form337";
const finding = (o: Record<string, unknown> = {}) => ({kind:"installation",name:"GI-275",make:"Garmin",model:"GI-275",part_number:"010-02246-10",serial_number:"ABC123",date:"2020-04-10",evidence:[{page:2,quote:"Installed Garmin GI-275, S/N ABC123."}],references:["STC SA02658SE"],confidence:0.92,...o});
const form = (o: Record<string, unknown> = {}) => ({pages:[1,2,3],tail_number:"N123AB",aircraft_serial:"12345",unit:"Airframe",work_type:"alteration",completion_date:"2020-04-10",approval_date:"2020-04-11",approval_status:"approved",amended:false,amends_date:"",summary:"Instrument installation.",findings:[finding()],warnings:[],...o});
const analysis = (forms: unknown[] = [form()], page_count = 3) => ({page_count,forms,warnings:[]});
test("337 groups continuations, keeps completion and approval dates distinct, no current-state inference", () => {
 const r=normalizeForm337(analysis()).forms[0]; assert.deepEqual(r.pages,[1,2,3]); assert.equal(r.completion_date,"2020-04-10"); assert.equal(r.approval_date,"2020-04-11"); assert.equal(r.findings[0].evidence[0].page,2); assert.equal("is_installed" in r.findings[0],false);
});
test("337 retains multiple forms and amendment metadata", () => {
 const r=normalizeForm337(analysis([form({pages:[1,2]}),form({pages:[3,4],amended:true,amends_date:"2020-04-10",findings:[finding({kind:"reference",evidence:[{page:4,quote:"Corrects original serial."}]})]})],4)); assert.equal(r.forms.length,2); assert.notEqual(r.forms[0].id,r.forms[1].id); assert.equal(r.forms[1].amends_date,"2020-04-10"); assert.equal(r.forms[1].findings[0].kind,"reference");
});
test("337 dates are unknown rather than guessed or clamped", () => {
 const r=normalizeForm337(analysis([form({completion_date:"2021-02-30",approval_date:"2020-04",approval_status:"signed",work_type:"installed",findings:[finding({date:"2020-04-10T00:00:00Z"})]})])).forms[0]; assert.equal(r.completion_date,null); assert.equal(r.approval_date,null); assert.equal(r.approval_status,"unknown"); assert.equal(r.work_type,"unknown"); assert.equal(r.findings[0].date,null); assert.ok(r.warnings.some(w=>w.includes("2021-02-30")));
});
test("337 rejects absent, out-of-form, or malformed source citations", () => {
 const r=normalizeForm337(analysis([form({pages:[1,2],findings:[finding({evidence:[{page:3,quote:"Wrong form"}]}),finding({evidence:[{page:2,quote:" "}]}),finding({evidence:[{page:"2",quote:"Wrong type"}]})]})])); assert.equal(r.forms[0].findings.length,0); assert.ok(r.forms[0].warnings.some(w=>w.includes("without source evidence")));
});
test("337 stable finding IDs deduplicate exact facts despite confidence/evidence order", () => {
 const a=finding({evidence:[{page:2,quote:"Installed"},{page:3,quote:"ABC123"}]}), b=finding({confidence:0.7,evidence:[{page:3,quote:"ABC123"},{page:2,quote:"Installed"}]}); const r=normalizeForm337(analysis([form({findings:[a,b]})])); assert.equal(r.forms[0].findings.length,1); assert.equal(r.forms[0].findings[0].id,normalizeForm337(analysis([form({findings:[b]})])).forms[0].findings[0].id);
});
test("337 unknown actions are references and malformed confidence is zero", () => {
 const f=normalizeForm337(analysis([form({findings:[finding({kind:"set_current_engine",confidence:NaN})]})])).forms[0]; assert.equal(f.findings[0].kind,"reference"); assert.equal(f.findings[0].confidence,0);
});
test("337 invalid source pages and unnamed findings are visibly omitted", () => {
 const r=normalizeForm337(analysis([form({pages:[3,1,2,2,0,99],findings:[finding({name:""})]}),form({pages:[]})])); assert.deepEqual(r.forms[0].pages,[1,2,3]); assert.equal(r.forms.length,1); assert.equal(r.forms[0].findings.length,0); assert.ok(r.warnings.length); assert.ok(r.forms[0].warnings.length);
});
test("337 empty non-forms allowed, malformed and oversized answers fail closed", () => {
 assert.equal(normalizeForm337(analysis([])).forms.length,0); for(const x of [null,[],{},analysis([],0),analysis([],FORM337_MAX_PAGES+1),{page_count:2,forms:"337"}]) assert.throws(()=>normalizeForm337(x),/valid forms/);
});
test("337 flatten maps global PDF pages to actual document citations", () => {
 const r=flattenForm337(normalizeForm337(analysis()),[{document_id:"front",pageCount:1},{document_id:"back",pageCount:2}]); assert.equal(r.findings[0].kind,"equipment_install"); assert.deepEqual(r.findings[0].citations,[{document_id:"back",page:1,quote:"Installed Garmin GI-275, S/N ABC123."}]); assert.equal(r.findings[0].event_date,"2020-04-10"); assert.equal(r.forms.length,1);
});

test("337 actual PDF structure is counted before AI, malformed files are recoverable", async () => {
 const bodies=["<< /Type /Catalog /Pages 2 0 R >>","<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>","<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>","<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>"];
 let pdf="%PDF-1.4\n"; const offsets=[0]; for(const [i,body] of bodies.entries()){offsets.push(Buffer.byteLength(pdf));pdf+=`${i+1} 0 obj\n${body}\nendobj\n`;}
 const xref=Buffer.byteLength(pdf);pdf+=`xref\n0 5\n0000000000 65535 f \n${offsets.slice(1).map(n=>String(n).padStart(10,"0")+" 00000 n ").join("\n")}\ntrailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
 assert.equal(await countForm337Pages(Buffer.from(pdf),"application/pdf"),2);
 assert.equal(await countForm337Pages(new Uint8Array(),"image/jpeg"),1);
 await assert.rejects(()=>countForm337Pages(Buffer.from("not PDF"),"application/pdf"),/could not be read/);
});
test("337 group limits fail before any provider access", async () => {
 await assert.rejects(()=>extractForm337Sources([]),/at most/);
 await assert.rejects(()=>extractForm337Sources([{document_id:"x",data:"",mediaType:"application/pdf",pageCount:FORM337_MAX_PAGES+1}]),/at most/);
});
test("337 verified source count overrides invented model count without inventing citations", () => {
 const r=normalizeForm337(analysis([form()],9999),3); assert.equal(r.page_count,3);
 assert.throws(()=>flattenForm337(r,[{document_id:"x",pageCount:2}]),/no longer match/);
});

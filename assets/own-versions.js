// Draft persistence. Decisions live separately so previewing or saving never accepts.
let vault = null;
const edition = book.edition, prefix = key + "/draft/";
const uid = () => globalThis.crypto?.randomUUID?.() || Date.now().toString(36)+"-"+Math.random().toString(36).slice(2);
function register(d) {
  const item=items.find(i=>i.id===d?.item);
  if(!item || d.edition!==edition) return;
  if(typeof d.name!=="string" || typeof d.uid!=="string" ||
     !Array.isArray(d.rows) || d.rows.length!==item.rows.length || !d.files) {
    ownVolatile=true;
    return;
  }
  const available=mine.get(d.item)||[];
  if(available.some(other=>other.uid===d.uid)) return;
  available.push(d);
  available.sort((a,b)=>a.created-b.created || a.uid.localeCompare(b.uid));
  mine.set(d.item,available);
  for(const [k,f] of Object.entries(d.files)) uploaded.set(k,f);
}
function openVault(){
  return new Promise((resolve,reject)=>{
    let req;
    try{req=indexedDB.open("manuscript-choice-versions",1);}catch(err){reject(err);return;}
    req.onupgradeneeded=()=>{
      const s=req.result.createObjectStore("versions",{keyPath:["edition","item","uid"]});
      s.createIndex("edition","edition");
    };
    req.onsuccess=()=>resolve(req.result); req.onerror=()=>reject(req.error);req.onblocked=()=>reject(Error("blocked"));
  });
}
async function storedDrafts(source){
  const records=[];
  if(vault){
    try {
      const values=await new Promise((resolve,reject)=>{
        const q=vault.transaction("versions").objectStore("versions").index("edition").getAll(source);
        q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error);
      });
      records.push(...values);
    } catch { ownVolatile=true; }
  }
  const sourcePrefix="manuscript-review/"+source+"/draft/";
  try {
    for(let i=0;i<localStorage.length;i++){
      const k=localStorage.key(i);
      if(k?.startsWith(sourcePrefix)) {
        try {records.push(JSON.parse(localStorage.getItem(k)));}
        catch {ownVolatile=true;}
      }
    }
  } catch {}
  return records;
}
async function restoreDrafts(){
  (await storedDrafts(edition)).forEach(register);
}
async function carryForward(){
  const prior=book.previous;
  if(!prior || mine.size)return;
  try{if(localStorage.getItem(key)!==null)return;}catch{return;}
  const oldKey="manuscript-review/"+prior.edition, eligible=new Set(prior.ids);
  const old=JSON.parse(localStorage.getItem(oldKey)||"{}"), next=Object.create(null);
  const records=await storedDrafts(prior.edition);
  if(localStorage.getItem(key)!==null)return;
  const notice=$("carry-info");
  notice.hidden=false;
  for(const record of records){
    if(record?.edition!==prior.edition || !eligible.has(record.item))continue;
    const copy={...record,edition};
    if(!await persistDraft(copy))ownVolatile=true;
    register(copy);
  }
  if(localStorage.getItem(key)!==null)return;
  let found=mine.size>0;
  for(const id of eligible){
    if(Object.hasOwn(old,id)){next[id]=old[id];found=true;}
    const preview=localStorage.getItem(oldKey+"/view/item-"+id);
    if(preview!==null){localStorage.setItem(key+"/view/item-"+id,preview);found=true;}
  }
  if(!found){
    notice.textContent=tr("未找到可沿用的本地记录，请保留旧页和版本包。","No matching local records. Keep the previous page and bundle.");
    return;
  }
  localStorage.setItem(key,JSON.stringify(next));
  const last=JSON.parse(localStorage.getItem(oldKey+"/view/current")||"null");
  if(items.some(item=>item.id===last))storeLocation("current",last);
  notice.textContent=tr("仅沿用上版未变项的本地记录，新增或改动项需重新审阅。","Only unchanged items carry over. Review new or revised items again.");
}
async function persistDraft(d){
  if(vault) {
    try{
      await new Promise((resolve,reject)=>{
        const tx=vault.transaction("versions","readwrite");
        tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);
        tx.objectStore("versions").add(d);
      });
      return true;
    } catch {}
  }
  try{localStorage.setItem(prefix+d.uid,JSON.stringify(d));return true;}catch{return false;}
}
// Inline editing. A row is removed only when its delete checkbox is set.
function clone(v){return v==null?v:JSON.parse(JSON.stringify(v));}
function normalize(v){return typeof v==="string"?{text:v}:(clone(v)||{});}
function addLabel(parent,label,control) {
  const el=node("label");el.append(node("span",label+" "),control);parent.append(el);
}
let editors=null, saving=false, dirty=false, originalName="", onLeave=null;
function updateDirty(){
  dirty=!!editors && ($("vname").value!==originalName || editors.some(e=>
    e.text.value!==e.initialText || e.removeRow.checked!==e.initialRemoval || e.removeImage.checked ||
    e.picture.files.length || e.source.files.length));
  $("commit").disabled=$("save-only").disabled=!dirty;
}
function leaveEditor(action, cancel=false){
  if(saving)return;
  if(!editors){action();return;}
  if(!dirty){finishInline();action();return;}
  onLeave=action;
  $("leave-save").hidden=cancel;
  $("leave-msg").textContent=cancel?tr("要放弃刚才的改动吗？","Discard the changes made in this edit?"):
    tr("可以先存为候选，再继续审阅。","Save an option before continuing your review.");
  $("leave").showModal();$("stay").focus();
}
$("stay").onclick=()=>$("leave").close();
$("leave").addEventListener("close",()=>{onLeave=null;});
$("drop").onclick=()=>{
  const action=onLeave;$("leave").close();finishInline();action?.();
};
$("leave-save").onclick=async()=>{
  const action=onLeave;$("leave").close();
  if(await commitInline(false))action?.();
};
function editControls(active) {
  document.body.classList.toggle("editing",active);
  $("edit-actions").hidden=!active;
  $("choices").hidden=active;
  $("edit-error").textContent="";
}
function attachRow(row,index,value,pair) {
  const base=normalize(value), cols=pair.querySelector(".cols");
  const [left,right]=cols.querySelectorAll(".col");
  cols.classList.remove("aligned");
  cols.classList.add("in-place");
  const title=right.querySelector("h4");
  title.querySelector("button")?.remove();title.querySelector(".picked")?.remove();
  title.firstChild.textContent=tr("编辑中","Editing");
  if(index===0) {
    const name=$("vname");
    title.append(name);name.hidden=false;
  }
  right.querySelectorAll(":scope > .prose,:scope > .meta").forEach(el=>el.remove());
  const surface=node("div",null,"edit-surface"), paint=node("div",null,"edit-paint");
  const text=node("textarea",null,"inline-text");
  text.value=base.text??"";text.spellcheck=false;
  text.setAttribute("aria-label",row.label+" · "+tr("修改稿正文","Edit revised text"));
  paint.setAttribute("aria-hidden","true");
  if(row.lang) surface.lang=text.lang=row.lang;
  surface.append(paint,text);right.append(surface);
  const picture=node("input"),source=node("input"),removeImage=node("input"),removeRow=node("input");
  picture.type=source.type="file";picture.accept="image/png,image/jpeg,image/webp";
  removeImage.type=removeRow.type="checkbox";removeRow.checked=value===null;
  removeRow.className="delete-row";
  const pictureRow=[row.before,base,...row.after].some(v=>v?.image);
  if(pictureRow){
    const media=node("details",null,"inline-media");media.append(node("summary",tr("更换图片或图源","Change image or source")));
    addLabel(media,tr("替换图片","Replacement image"),picture);
    addLabel(media,tr("附图源","Source file"),source);
    if(base.image)addLabel(media,tr("移除图像","Remove image"),removeImage);
    media.append(node("p",tr("附件内容和内嵌元数据会原样保存。","Attachment contents and embedded metadata are preserved."),"hint"));
    right.append(media);
    media.addEventListener("change",e=>{
      if(e.target===picture && picture.files.length)removeRow.checked=removeImage.checked=false;
      if(e.target===source && source.files.length)removeRow.checked=false;
      if(e.target===removeImage && removeImage.checked){
        picture.value="";
        source.value="";
      }
      refresh();updateDirty();
    });
  }
  const deletion=node("label",null,"delete-control");
  deletion.append(removeRow,tr(" 删除整行"," Delete this row"));
  right.append(deletion);
  removeRow.onchange=()=>{refresh();updateDirty();};
  function refresh(){
    right.classList.toggle("removed",removeRow.checked);
    const value=removeRow.checked?"":text.value;
    const bands=comparison(blockText(row.before),value,row.lang);
    const oldProse=left.querySelector(".prose");
    if(oldProse){const p=prose(bands,"left",row.before?.mark);if(row.lang)p.lang=row.lang;oldProse.replaceWith(p);}
    const highlighted=prose(bands,"right");paint.replaceChildren(...highlighted.childNodes);
  }
  text.addEventListener("input",()=>{removeRow.checked=false;refresh();updateDirty();});
  refresh();
  return {base,text,picture,source,removeImage,removeRow,index,initialText:text.value,initialRemoval:removeRow.checked};
}
function startInline(index,offset=null){
  if(editors)return;
  const item=current(),draft=previewDraft();
  let n=drafts(item).length+1;
  while(names(item).includes(tr("我的版本 ","My version ")+n)) n++;
  $("vname").value=tr("我的版本 ","My version ")+n;
  originalName=$("vname").value;dirty=false;editControls(true);$("action-note").textContent="";
  editors=item.rows.map((row,i)=>attachRow(row,i,draft?draft.rows[i]:row.after[candidate],$("rows").children[i]));
  filterLanguages();
  updateDirty();const input=editors[index].text;input.focus({preventScroll:true});
  const at=Math.min(offset??input.value.length,input.value.length);input.setSelectionRange(at,at);
}
function finishInline(){
  const name=$("vname");name.hidden=true;$("edit-actions").append(name);
  editors=null;dirty=false;editControls(false);display();
}
$("rows").addEventListener("click",e=>{
  if(editors)return;
  const pair=e.target.closest(".pair"), button=e.target.closest(".edit-trigger");
  const paragraph=e.target.closest(".col+.col .prose");
  if(!pair || (!button && !paragraph))return;
  if(!button && !window.getSelection().isCollapsed)return;
  let offset=null;
  if(paragraph){
    const hit=document.caretRangeFromPoint?.(e.clientX,e.clientY);
    if(hit && paragraph.contains(hit.startContainer)){
      const range=document.createRange();range.selectNodeContents(paragraph);range.setEnd(hit.startContainer,hit.startOffset);
      offset=range.toString().length;
    }
  }
  startInline(Array.from($("rows").children).indexOf(pair),offset);
});
$("cancel-edit").onclick=()=>leaveEditor(()=>{},true);
$("vname").oninput=updateDirty;
window.addEventListener("beforeunload",e=>{if(dirty){e.preventDefault();e.returnValue="";}});

// Keep upload names out of saved records, plain text and both JSON exports.
const previewExtensions={"image/png":"png","image/jpeg":"jpg","image/webp":"webp"};
const sourceExtensions=new Set([
  "ai","csv","docx","drawio","eps","gif","jpeg","jpg","json","ods","odg",
  "pdf","png","pptx","psd","svg","tif","tiff","tsv","txt","webp","xlsx","zip"
]);
function attachmentAlias(id,mime,name) {
  const ext=previewExtensions[mime];
  const suffix=name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  const fileType=ext || (sourceExtensions.has(suffix)?suffix:"bin");
  return (ext?"image-":"source-")+id.slice(-8)+"."+fileType;
}
async function loadFile(file,image,id) {
  let mime="application/octet-stream";
  if(image){
    const b=new Uint8Array(await file.slice(0,12).arrayBuffer());
    const signature=Array.from(b,x=>x.toString(16).padStart(2,"0")).join("");
    if(signature.startsWith("89504e470d0a1a0a")) mime="image/png";
    else if(signature.startsWith("ffd8ff")) mime="image/jpeg";
    else if(signature.startsWith("52494646") && signature.slice(16,24)==="57454250") mime="image/webp";
    else throw Error(tr("请选择 PNG、JPEG 或 WebP 预览图；其他格式可作为图源附上。","Choose a PNG, JPEG or WebP preview; other formats can be attached as source files."));
  }
  const data=await new Promise((resolve,reject)=>{
    const r=new FileReader();r.onerror=()=>reject(r.error);r.onload=()=>resolve(r.result);
    r.readAsDataURL(new Blob([file],{type:mime}));
  });
  if(image) await new Promise((resolve,reject)=>{
    const im=new Image();im.onload=resolve;im.onerror=()=>reject(Error(tr("预览图无法打开","Image cannot be decoded")));im.src=data;
  });
  return {name:attachmentAlias(id,mime,file.name),data};
}
async function makeCandidate(){
  const item=current(), name=$("vname").value.trim();
  if(!name || names(item).includes(name)) throw Error(tr("请填写一个新的版本名称。","Enter a distinct version name."));
  const rows=[], files=Object.create(null);
  async function attach(file,image){
    const id="upload-"+uid();
    files[id]=await loadFile(file,image,id);return id;
  }
  for(const e of editors){
    if(e.removeRow.checked){rows.push(null);continue;}
    const b=normalize(e.base);
    delete b.mark;
    if(e.text.value!=="") b.text=e.text.value; else delete b.text;
    if(e.removeImage.checked){delete b.image;delete b.filename;delete b.alt;delete b.source;}
    if(e.picture.files.length) {
      b.image=await attach(e.picture.files[0],true);b.filename=files[b.image].name;
      delete b.source;delete b.alt;
    }
    if(e.source.files.length) b.source=await attach(e.source.files[0],false);
    if(b.source && !b.image) throw Error(tr("附图源时请同时提供预览图。","Attach a preview for the source file."));
    if(!b.image && !b.text?.trim()) throw Error(item.rows[e.index].label+" · "+tr("请填写内容，或勾选“删除整行”。","Enter content or check “Delete this row”."));
    for(const k of [b.image,b.source]) if(k && !book.assets[k] && !files[k]){
      const data=uploaded.get(k);
      if(!data) throw Error(tr("找不到此前上传的文件，请重新选择。","Previously attached file missing; select it again."));
      files[k]=data;
    }
    rows.push(b);
  }
  return {edition,item:item.id,uid:uid(),name,created:Date.now(),rows,files};
}
async function commitInline(adopt){
  if(saving || !editors || !dirty)return false;
  saving=true;
  $("edit-actions").inert=true;
  $("rows").inert=true;
  try{
    const d=await makeCandidate();
    const durable=await persistDraft(d);
    register(d);ownVolatile=ownVolatile||!durable;
    try{localStorage.setItem(key+"/signal",d.uid);}catch{}
    candidate=current().options.length+drafts(current()).findIndex(v=>v.uid===d.uid);
    rememberPreview();finishInline();
    if(adopt)remember({kind:"own",uid:d.uid,name:d.name});
    $("action-note").textContent=adopt?"":tr("候选已保存","Option saved")+" · "+d.name;
    optionButton(candidate)?.focus({preventScroll:true});return true;
  } catch(err){$("edit-error").textContent=err.message||String(err);return false;}
  finally{saving=false;$("edit-actions").inert=false;$("rows").inert=false;}
}
$("commit").onclick=()=>commitInline(true);
$("save-only").onclick=()=>commitInline(false);

// Build the export from the decisions, never from the currently visible preview.
// A missing custom version counts as pending, exactly as in the progress bar.
function exportDecision(item) {
  const choice=choices[item.id];
  const selection=isPending(item)?{kind:"pending"}:choice;
  return {
    id:item.id,where:item.where,title:item.title,rows:item.rows.map(r=>r.label),
    selection,option:selection.kind==="accept"?item.options[selection.n]:null
  };
}
function exportVersion(draft,files,backup) {
  const {item,uid,name,rows}=draft;
  // Walk the included rows only. Never copy the entire upload registry.
  for(const row of rows){
    for(const id of [row?.image,row?.source]){
      if(!id || files[id])continue;
      const file=book.assets[id]?{name:row.filename,data:book.assets[id]}:draft.files[id];
      if(!file?.data)throw Error(tr("附件缺失，请先找回原文件。","Missing attachment. Recover the file before exporting."));
      files[id]={name:file.name,data:file.data};
    }
  }
  const version={edition,item,uid,name,rows};
  if(backup)version.created=draft.created;
  return version;
}
function buildBundle(backup) {
  const files=Object.create(null);
  const versions=backup
    ? items.flatMap(drafts)
    : items.map(item=>chosenDraft(item,choices[item.id])).filter(Boolean);
  return {
    format:"manuscript-review-decisions/v1",scope:backup?"backup":"selected",
    edition,title:book.title,sources:book.sources,decisions:items.map(exportDecision),
    ownVersions:versions.map(draft=>exportVersion(draft,files,backup)),files
  };
}
function downloadBundle(backup) {
  try {
    const data=buildBundle(backup);
    const name=(backup?"review-private-backup-":"review-selected-")+edition.slice(0,8)+".json";
    downloadFile(name,JSON.stringify(data),"application/json");
    $("copied").textContent=backup
      ? tr("私人备份含未采纳的草稿，请妥善保管。","Keep this backup private. It can include unselected drafts.")
      : tr("已选版本包含自拟稿 ","Accepted custom versions included · ")+data.ownVersions.length;
  } catch(error) {
    $("copied").textContent=error.message;
  }
}
$("selected-bundle").onclick=()=>downloadBundle(false);
$("bundle").onclick=()=>downloadBundle(true);

async function startEditor(){
  try{vault=await openVault();}catch{}
  await restoreDrafts();await carryForward();
  read();const id=locationValue("current");move(Math.max(0,items.findIndex(i=>i.id===id)),false);
  window.addEventListener("storage",async e=>{
    if(e.key!==key+"/signal")return;
    const preview=previewDraft();
    await restoreDrafts();
    if(canSave)read();
    if(preview && current().id===preview.item){
      candidate=current().options.length+drafts(current()).indexOf(preview);
    }
    if(!editors)display();else status();
    if($("list").open)renderList();
  });
}

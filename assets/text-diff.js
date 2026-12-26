// Match whole sentences first so unchanged passages can share the same grid track.
const segmenters = new Map();
const MAX_DIFF_CELLS = 1_500_000;
function fallbackSentences(text) {
  // Retain punctuation, whitespace and decimal points without a locale segmenter.
  return text.split(/(?<=[。！？!?\n])|(?<=\.)(?=\s|$)/u).filter(Boolean);
}
function splitText(text, granularity, lang) {
  const primary = (lang || "").toLowerCase().split(/[-_]/)[0];
  const locale = ["en","zh"].includes(primary) ? primary : /\p{Script=Han}/u.test(text) ? "zh" : "en";
  const key = locale + granularity;
  if (typeof Intl.Segmenter === "function") {
    if (!segmenters.has(key)) segmenters.set(key, new Intl.Segmenter(locale, {granularity}));
    return Array.from(segmenters.get(key).segment(text), entry => entry.segment);
  }
  if (granularity === "sentence") return fallbackSentences(text);
  return text.match(/\p{Script=Han}|[\p{Script=Latin}\p{M}\p{N}]+|\s+|./gsu) || [];
}

// Ordered matching pairs. Trim shared ends and bound the matrix for unusually large rows.
function commonPairs(a, b) {
  let left = 0, ae = a.length, be = b.length;
  while (left < ae && left < be && a[left] === b[left]) left++;
  while (ae > left && be > left && a[ae-1] === b[be-1]) { ae--; be--; }
  const result = Array.from({length:left}, (_,i) => [i,i]);
  const n = ae-left, m = be-left;
  if (n && m && (n+1)*(m+1) <= MAX_DIFF_CELLS) {
    const width = m+1, lengths = new Uint32Array((n+1)*width);
    for (let i=n-1; i>=0; i--) for (let j=m-1; j>=0; j--) {
      const k=i*width+j;
      lengths[k] = a[left+i]===b[left+j] ? 1+lengths[k+width+1] : Math.max(lengths[k+width],lengths[k+1]);
    }
    let i=0, j=0;
    while (i<n && j<m) {
      if (a[left+i]===b[left+j]) {result.push([left+i,left+j]);i++;j++;}
      else if (lengths[(i+1)*width+j]>=lengths[i*width+j+1]) i++;
      else j++;
    }
  } else if (n && m) {
    // Large replacements use a monotone match instead of a quadratic matrix.
    // Highlight boundaries can differ, but both columns retain every character.
    const positions = new Map();
    for (let j=left; j<be; j++) {
      if (!positions.has(b[j])) positions.set(b[j],[]);
      positions.get(b[j]).push(j);
    }
    let cursor=left;
    for (let i=left; i<ae; i++) {
      const offsets=positions.get(a[i]);
      if (!offsets) continue;
      let lo=0, hi=offsets.length;
      while (lo<hi) {const mid=(lo+hi)>>>1;if(offsets[mid]<cursor)lo=mid+1;else hi=mid;}
      if (lo<offsets.length) {result.push([i,offsets[lo]]);cursor=offsets[lo]+1;}
    }
  }
  for (let i=ae,j=be; i<a.length; i++,j++) result.push([i,j]);
  return result;
}
function chunks(a,b) {
  const result=[];
  function push(left,right,equal) {
    if (!left && !right) return;
    const prev=result[result.length-1];
    if (prev && prev.equal===equal) {prev.left+=left;prev.right+=right;}
    else result.push({left,right,equal});
  }
  let x=0,y=0;
  for (const [i,j] of commonPairs(a,b)) {
    push(a.slice(x,i).join(""),b.slice(y,j).join(""),false);
    push(a[i],b[j],true); x=i+1;y=j+1;
  }
  push(a.slice(x).join(""),b.slice(y).join(""),false);
  return result;
}
function wordChanges(left,right,lang) {
  const parts=chunks(splitText(left,"word",lang),splitText(right,"word",lang));
  // Isolated particles or punctuation in a replacement otherwise create a speckled paragraph.
  const spans=[];
  for (let i=0;i<parts.length;i++) {
    const p=parts[i];
    const weak = p.equal && i>0 && i+1<parts.length && /^(?:[\s\p{P}]+|[的了和与于是在也等])$/u.test(p.left);
    const change=!p.equal||weak, prev=spans[spans.length-1];
    if (prev && prev.change===change) {prev.left+=p.left;prev.right+=p.right;}
    else spans.push({left:p.left,right:p.right,change});
  }
  // A one-character edit inside a Chinese word should not color the shared part.
  const out=[];
  for(const s of spans) {
    if(!s.change || !s.left || !s.right) {out.push(s);continue;}
    const a=Array.from(s.left), b=Array.from(s.right);
    let start=0, i=a.length, j=b.length;
    const canTrim=c=>/[\p{Script=Han}\p{P}\s]/u.test(c);
    while(start<i && start<j && a[start]===b[start] && canTrim(a[start])) start++;
    while(i>start && j>start && a[i-1]===b[j-1] && canTrim(a[i-1])){i--;j--;}
    const lead=a.slice(0,start).join(""), tail=a.slice(i).join("");
    if(lead)out.push({left:lead,right:lead,change:false});
    out.push({left:a.slice(start,i).join(""),right:b.slice(start,j).join(""),change:true});
    if(tail)out.push({left:tail,right:tail,change:false});
  }
  return out;
}
function comparison(left,right,lang) {
  if(left===right)return [[{left,right,change:false}]];
  // Semicolons often become periods in revised academic prose. Align the clause
  // by its wording, then let the word diff show the punctuation change itself.
  const units=text=>splitText(text,"sentence",lang).flatMap(s=>s.split(/(?<=[；;])/u)).filter(Boolean);
  const key=s=>s.trimEnd().replace(/[。！？.!?；;]+$/u,"") || s;
  const a=units(left), b=units(right), bands=[];
  let ai=0, bi=0, alignedLeft="", alignedRight="";
  function add(x,y) {
    if(x||y) bands.push(x===y?[{left:x,right:y,change:false}]:wordChanges(x,y,lang));
  }
  for (const [i,j] of commonPairs(a.map(key),b.map(key))) {
    if(i>ai || j>bi) {
      add(alignedLeft,alignedRight);alignedLeft="";alignedRight="";
      add(a.slice(ai,i).join(""),b.slice(bi,j).join(""));
    }
    alignedLeft+=a[i];alignedRight+=b[j];ai=i+1;bi=j+1;
  }
  add(alignedLeft,alignedRight);
  add(a.slice(ai).join(""),b.slice(bi).join(""));
  return bands;
}
const blockText=v=>typeof v==="string"?v:(v?.text??"");
function prose(bands,side,marks) {
  const p=node("p",null,"prose"), full=bands.flat().map(s=>s[side]).join("");
  const cues=(marks||[]).map(m=>[full.indexOf(m),m.length]).filter(([i])=>i>=0).sort((a,b)=>a[0]-b[0]);
  let at=0, cue=0;
  for (const band of bands) {
    const line=node("span",null,"band");
    for(const part of band) {
      const str=part[side];if(!str)continue;
      const wrap=part.change?node(side==="left"?"del":"ins"):line;
      if(part.change)line.append(wrap);
      const end=at+str.length;
      while(at<end) {
        while(cue<cues.length && cues[cue][0]+cues[cue][1]<=at)cue++;
        const c=cues[cue], inside=c&&c[0]<=at;
        const stop=Math.min(end,c?(inside?c[0]+c[1]:c[0]):end);
        const value=full.slice(at,stop);
        wrap.append(inside?node("mark",value):value);at=stop;
      }
    }
    if(!line.hasChildNodes())line.classList.add("gap");
    p.append(line);
  }
  return p;
}
function compareCells(row,after,heading) {
  const cols=node("div",null,"cols");
  const bands=comparison(blockText(row.before),blockText(after),row.lang);
  if(row.before!==null && after!==null && !row.before?.image && !after?.image && !row.before?.source && !after?.source && blockText(row.before) && blockText(after)){
    cols.classList.add("aligned");
    cols.style.setProperty("--bands",bands.length);
    cols.style.setProperty("--tracks",bands.length+1);
  }
  cols.append(cell(row.before,tr("原文","Original"),row.label,row.lang,true,bands),
              cell(after,heading,row.label,row.lang,false,bands));
  return cols;
}

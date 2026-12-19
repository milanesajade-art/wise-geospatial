(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const emit = (event, data = {}) => {
    if (typeof window.gtag === "function") window.gtag("event", event, {service_page:"property_intelligence", ...data});
  };
  // Homepage entry: retain the typed address only for this same-tab transition.
  // Never put a property address into a URL or analytics event.
  const homeForm = $("homePropertyLookup");
  if (homeForm) homeForm.addEventListener("submit", e => {
    e.preventDefault();
    const value = $("home-property-address").value.trim();
    if (!value) return;
    try { sessionStorage.setItem("wg_property_address", value); } catch (_) {}
    emit("property_lookup_entry", {entry_point:"homepage"});
    window.location.assign("property-intelligence.html#lookup");
  });
  const lookupForm = $("piLookupForm");
  if (!lookupForm) return;
  const dock=document.querySelector("[data-lead-dock]");
  if(dock) dock.setAttribute("href","#property-request");
  function revealResults(){const target=$("pi-results");target.scrollIntoView({behavior:window.matchMedia("(prefers-reduced-motion: reduce)").matches?"auto":"smooth",block:"start"});target.focus({preventScroll:true});}

  const API = "https://services.arcgis.com/g1fRTDLeMgspWrYp/ArcGIS/rest/services/BCAD_Parcels/FeatureServer/0/query";
  const FIELDS = "OBJECTID,PropID,Situs,legal_acre,LandSqft";
  const directionWords = new Set(["N","S","E","W","NE","NW","SE","SW","NORTH","SOUTH","EAST","WEST","NORTHEAST","NORTHWEST","SOUTHEAST","SOUTHWEST"]);
  let sequence = 0, activeLookup = null, activeGeometry = null, matches = [], currentAddress = "", lookupState = "manual", editingContactAddress = false, demoMode = false, emailDraft = "";
  const form = $("piInquiryForm"), lookupAddress = $("pi-address"), inquiryAddress = $("pi-inquiry-address");
  const statuses = {
    manual:"Manual request (no lookup)",
    searching:"Public GIS lookup pending",
    match:"Suggested BCAD public parcel match",
    choose:"Multiple possible public parcels; no parcel selected",
    none:"No public parcel address match",
    unavailable:"Public GIS source unavailable",
    invalid:"Manual review requested; search address incomplete",
    changed:"Address edited after lookup; manual confirmation needed"
  };
  function state(kind, message, label) {
    lookupState = kind;
    $("pi-status").textContent = message;
    $("pi-badge").textContent = label;
    $("pi-badge").dataset.state = kind;
    $("pi-inquiry-status").value = demoMode?statuses.manual:(statuses[kind] || statuses.manual);
    $("pi-retry").hidden = kind !== "unavailable";
    $("pi-empty").hidden = kind !== "manual";
    updateEmailFallback();
  }
  function streetTerms(value) {
    const street = value.toUpperCase().split(",")[0].replace(/[.]/g," ").replace(/[^A-Z0-9'\-\s]/g," ").trim().split(/\s+/);
    const house = street.shift() || "";
    if (!/^\d{1,7}[A-Z]?$/.test(house)) return null;
    const name = street.find(w => !directionWords.has(w) && /^[A-Z0-9][A-Z0-9'\-]*$/.test(w));
    if (!name || name.length < 2) return null;
    // Permit only safe address tokens. SQL metacharacters are never taken directly from the full address.
    const safe = name.replace(/[^A-Z0-9]/g,"");
    if (safe.length < 2) return null;
    return {house, name:safe.slice(0,40)};
  }
  async function query(params, controller, timeout = 10000) {
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const url = new URL(API);
      for (const [key,value] of Object.entries(params)) url.searchParams.set(key,String(value));
      const response = await fetch(url, {signal:controller.signal, credentials:"omit", cache:"no-store", referrerPolicy:"no-referrer"});
      if (!response.ok) throw new Error("Public parcel service HTTP " + response.status);
      const data = await response.json();
      if (data.error || !Array.isArray(data.features)) throw new Error("Public parcel service returned an error");
      return data;
    } finally { clearTimeout(timer); }
  }
  function resetMatch() {
    $("pi-result-data").hidden = true;
    $("pi-map").hidden = true;
    $("pi-map-loading").hidden = true;
    $("pi-map-unavailable").hidden = true;
    $("pi-inquiry-parcel").value = "";
    $("pi-inquiry-match").value = "";
    $("pi-prefill").hidden = true;
    $("pi-prefill").textContent = "";
    $("pi-empty").hidden = currentAddress !== "";
    updateEmailFallback();
  }
  function clearResults() {
    resetMatch();
    $("pi-matches").hidden = true;
    $("pi-match-select").replaceChildren(new Option("Select a parcel",""));
    $("pi-unmatched").hidden = true;
    matches = [];
  }
  function readableNumber(value, places) {
    return value !== null && value !== undefined && Number.isFinite(Number(value)) && Number(value)>0
      ? Number(value).toLocaleString("en-US",{maximumFractionDigits:places})
      : "Not reported";
  }
  function drawParcel(rings) {
    const valid = Array.isArray(rings) ? rings.map(r => Array.isArray(r) ? r.filter(p=>Array.isArray(p)&&Number.isFinite(p[0])&&Number.isFinite(p[1])) : []).filter(r=>r.length>=3) : [];
    if (!valid.length) return false;
    let minX=Infinity,maxX=-Infinity,minY=Infinity,maxY=-Infinity;
    for (const ring of valid) for (const [x,y] of ring) {minX=Math.min(minX,x);maxX=Math.max(maxX,x);minY=Math.min(minY,y);maxY=Math.max(maxY,y);}
    if (!(maxX>minX && maxY>minY)) return false;
    const canvas=$("pi-canvas"), ctx=canvas.getContext("2d");
    if (!ctx) return false;
    const w=canvas.width,h=canvas.height, pad=45, scale=Math.min((w-pad*2)/(maxX-minX),(h-pad*2)/(maxY-minY));
    const cx=(minX+maxX)/2,cy=(minY+maxY)/2;
    const pt=([x,y])=>[w/2+(x-cx)*scale,h/2-(y-cy)*scale];
    ctx.clearRect(0,0,w,h);
    ctx.fillStyle="#0b1d29";ctx.fillRect(0,0,w,h);
    ctx.strokeStyle="#1e3947";ctx.lineWidth=1;
    for(let x=0;x<w;x+=38){ctx.beginPath();ctx.moveTo(x,0);ctx.lineTo(x,h);ctx.stroke();}
    for(let y=0;y<h;y+=38){ctx.beginPath();ctx.moveTo(0,y);ctx.lineTo(w,y);ctx.stroke();}
    ctx.beginPath();
    for (const r of valid) {const [x,y]=pt(r[0]);ctx.moveTo(x,y);for(const p of r.slice(1)){const [px,py]=pt(p);ctx.lineTo(px,py);}ctx.closePath();}
    ctx.fillStyle="rgba(54,218,212,.22)";ctx.fill("evenodd");
    ctx.strokeStyle="#5ce5eb";ctx.lineWidth=2.8;ctx.lineJoin="round";ctx.stroke();
    // A simple north indicator; no survey dimensions or legal lines.
    ctx.fillStyle="#edf8fb";ctx.textAlign="center";ctx.font="700 16px Manrope, sans-serif";ctx.fillText("N",w-35,26);
    ctx.beginPath();ctx.moveTo(w-35,36);ctx.lineTo(w-25,58);ctx.lineTo(w-35,53);ctx.lineTo(w-45,58);ctx.closePath();ctx.fill();
    ctx.textAlign="left";ctx.font="600 12px Manrope, sans-serif";ctx.fillStyle="#c6dde7";ctx.fillText("APPRAISAL GIS • PRELIMINARY",14,h-13);
    return true;
  }
  function setCandidate(a, requested) {
    const id=a.PropID == null ? "" : String(a.PropID), address=String(a.Situs||"").trim();
    $("pi-result-data").hidden=false;$("pi-empty").hidden=true;$("pi-unmatched").hidden=true;
    $("pi-matched-address").textContent=address || "Parcel address not reported";
    $("pi-parcel-id").textContent=id || "Not reported";
    $("pi-acres").textContent=readableNumber(a.legal_acre,4) + (Number(a.legal_acre)>0?" ac":"");
    $("pi-sqft").textContent=readableNumber(a.LandSqft,0)+(Number(a.LandSqft)>0?" sq ft":"");
    $("pi-source-date").textContent="Retrieved "+new Date().toLocaleDateString("en-US",{year:"numeric",month:"short",day:"numeric"});
    $("pi-demo-notice").hidden=!demoMode;
    const cta=$("pi-use-match");cta.textContent=demoMode?"Ask Kyle About Your Own Property":"Ask Kyle About This Property";
    if (!demoMode) {
      inquiryAddress.value=requested;editingContactAddress=false;
      $("pi-inquiry-parcel").value=id;
      $("pi-inquiry-match").value=address;
      $("pi-prefill").textContent="Suggested public parcel: "+(id?"#"+id+" · ":"")+address+". Please confirm it is the property you intended.";
      $("pi-prefill").hidden=false;
    }
    state("match",demoMode?"Here is an example of the public parcel data you can explore. Enter your own address above to look up your property.":"A public parcel result is available. Verify that the address below is your intended property.",demoMode?"Example preview":"Suggested match");
    if(demoMode)$("pi-inquiry-status").value=statuses.manual;
  }
  async function selectParcel(index) {
    if (activeGeometry) activeGeometry.abort();
    resetMatch();
    if (!Number.isInteger(index) || index<0 || index>=matches.length) {
      state("choose","More than one possible parcel was returned. Select the matching address or request manual help.","Select a match");
      $("pi-unmatched").hidden=false;return;
    }
    const a=matches[index].attributes;
    if (!a) return;
    setCandidate(a,currentAddress);
    emit("property_parcel_selected",{lookup_mode:demoMode?"example":"visitor"});
    const objectID=Number(a.OBJECTID);
    if (!Number.isInteger(objectID) || objectID<0) {$("pi-map-unavailable").hidden=false; return;}
    const run=sequence, controller=new AbortController();
    activeGeometry=controller;
    $("pi-map-loading").hidden=false;
    try {
      const data=await query({where:"OBJECTID="+objectID,outFields:FIELDS,returnGeometry:true,returnZ:false,returnM:false,outSR:3857,f:"json"},controller);
      if (run!==sequence || activeGeometry!==controller || lookupState!=="match") return;
      const available=drawParcel(data.features[0]?.geometry?.rings);
      $("pi-map").hidden=!available;$("pi-map-unavailable").hidden=available;
      emit("property_outline_result",{outline_status:available?"available":"unavailable"});
    } catch (_) {
      if (run===sequence && activeGeometry===controller && lookupState==="match") {$("pi-map-unavailable").hidden=false;emit("property_outline_result",{outline_status:"unavailable"});}
    } finally {if(run===sequence && activeGeometry===controller)$("pi-map-loading").hidden=true;}
  }
  async function lookup(example=false) {
    demoMode=example;
    if (activeLookup) activeLookup.abort();
    if (activeGeometry) activeGeometry.abort();
    const run=++sequence;
    const requested=lookupAddress.value.trim();
    currentAddress=requested;
    clearResults();
    if(!demoMode)inquiryAddress.value=requested;
    editingContactAddress=false;
    if (!requested) {
      state("invalid","Enter a property street address, or use the manual review form below.","Address needed");
      $("pi-unmatched").hidden=false;revealResults();return;
    }
    const terms=streetTerms(requested);
    if (!terms) {
      state("invalid","A street number and street name are needed for instant lookup. You can still submit the location for a manual review.","Manual review");
      $("pi-unmatched").hidden=false;revealResults();return;
    }
    state("searching","Searching the public Bexar parcel layer…","Searching");
    $("pi-search-button").disabled=true;$("pi-search-button").textContent="Searching…";
    $("pi-example").disabled=true;
    emit("property_lookup_start",{lookup_mode:demoMode?"example":"visitor"});
    const controller=new AbortController();activeLookup=controller;
    try {
      const data=await query({where:"UPPER(Situs) LIKE '"+terms.house+" %"+terms.name+"%'",outFields:FIELDS,returnGeometry:false,resultRecordCount:20,f:"json"},controller);
      if (run!==sequence) return;
      matches=data.features.filter(x=>x?.attributes?.Situs);
      if (!matches.length) {
        state("none","No matching address was found in the public Bexar parcel layer. Check your spelling or request manual review. No result does not mean the property does not exist.","No match");
        $("pi-unmatched").hidden=false;emit("property_lookup_result",{lookup_mode:demoMode?"example":"visitor",lookup_result:"no_match"});return;
      }
      if(matches.length===1 && !data.exceededTransferLimit){emit("property_lookup_result",{lookup_mode:demoMode?"example":"visitor",lookup_result:"single_match"});void selectParcel(0);}
      else {
        const select=$("pi-match-select");
        matches.forEach((f,i)=>select.add(new Option(String(f.attributes.Situs)+" · Parcel "+(f.attributes.PropID??"not reported"),String(i))));
        $("pi-matches").hidden=false;
        $("pi-unmatched").hidden=false;
        state("choose",data.exceededTransferLimit?"Several possible addresses were found (first 20 shown). Choose a matching property or request manual review.":"Several possible addresses were found. Choose the matching property or request manual review.","Select a match");
        emit("property_lookup_result",{lookup_mode:demoMode?"example":"visitor",lookup_result:"multiple_matches"});
      }
    } catch (_) {
      if (run!==sequence) return;
      state("unavailable","The public GIS service could not return results right now. You can still send a property inquiry for manual follow-up.","Manual review");
      $("pi-unmatched").hidden=false;emit("property_lookup_result",{lookup_mode:demoMode?"example":"visitor",lookup_result:"unavailable"});
    } finally {
      if(run===sequence){$("pi-search-button").disabled=false;$("pi-search-button").textContent="Look Up Property";$("pi-example").disabled=false;revealResults();}
    }
  }
  function updateEmailFallback(){
    const address=inquiryAddress.value.trim(), purpose=$("pi-purpose").value, matched=$("pi-inquiry-match").value, parcel=$("pi-inquiry-parcel").value;
    const detail=$("pi-details").value.trim().slice(0,500), preferred=$("pi-contact").value, phone=$("pi-phone").disabled?"":$("pi-phone").value.trim();
    const lines=["Hello Kyle,","I'd like to discuss a property with Wise Geospatial.","", "Property: "+(address||"[enter property location]"), "Project goal: "+(purpose||"[enter goal]")];
    if (matched) lines.push("Suggested public parcel: "+matched+(parcel?" (#"+parcel+")":""));
    if (detail) lines.push("Additional details: "+detail);
    lines.push("Preferred follow-up: "+preferred);
    if (phone) lines.push("Phone: "+phone);
    lines.push("","Thank you.");
    emailDraft="mailto:kwise@wisegeospatial.com?subject="+encodeURIComponent("Wise Geospatial — Property Intelligence Inquiry")+"&body="+encodeURIComponent(lines.join("\n"));
  }
  lookupForm.addEventListener("submit",e=>{e.preventDefault();lookup();});
  $("pi-example").addEventListener("click",()=>{lookupAddress.value="100 Military Plaza, San Antonio";emit("property_example_click");lookup(true);});
  $("pi-retry").addEventListener("click",()=>{emit("property_lookup_retry");lookup(demoMode);});
  $("pi-match-select").addEventListener("change",e=>selectParcel(e.target.value===""?-1:Number(e.target.value)));
  $("pi-manual-link").addEventListener("click",()=>{
    const typed=lookupAddress.value.trim();
    if (typed && !demoMode && typed!==inquiryAddress.value.trim()) {if(activeLookup)activeLookup.abort();if(activeGeometry)activeGeometry.abort();++sequence;currentAddress=typed;clearResults();inquiryAddress.value=typed;$("pi-search-button").disabled=false;$("pi-search-button").textContent="Look Up Property";$("pi-example").disabled=false;state("manual","A manual review can help identify the right parcel and available resources.","Manual review");$("pi-unmatched").hidden=false;}
    emit("property_manual_review_click");
  });
  inquiryAddress.addEventListener("input",()=>{
    if (inquiryAddress.value.trim()!==currentAddress && currentAddress && !demoMode) {
      editingContactAddress=true;
      $("pi-inquiry-parcel").value="";$("pi-inquiry-match").value="";$("pi-prefill").hidden=true;
      $("pi-inquiry-status").value=statuses.changed;lookupState="changed";
      if(activeGeometry)activeGeometry.abort();$("pi-map-loading").hidden=true;
      if($("pi-search-button").disabled){if(activeLookup)activeLookup.abort();++sequence;$("pi-search-button").disabled=false;$("pi-search-button").textContent="Look Up Property";$("pi-example").disabled=false;state("changed","You edited the inquiry location. Send your request for manual review, or search the correct address.","Manual review");$("pi-unmatched").hidden=false;}
    }
    updateEmailFallback();
  });
  function focusInquiry(origin) {
    $("property-request").scrollIntoView({behavior:window.matchMedia("(prefers-reduced-motion: reduce)").matches?"auto":"smooth",block:"start"});
    $("pi-inquiry-heading").focus({preventScroll:true});
    emit("property_review_cta_click",{entry_point:origin,lookup_status:demoMode?"manual":lookupState,lookup_mode:demoMode?"example":"visitor"});
  }
  $("pi-use-match").addEventListener("click",e=>{
    e.preventDefault();
    if (editingContactAddress && !demoMode) {const selected=$("pi-match-select").value;const chosen=matches.length===1?matches[0]:matches[Number(selected)];if(chosen?.attributes)setCandidate(chosen.attributes,currentAddress);}
    focusInquiry("parcel_result");
  });
  $("pi-unmatched-cta").addEventListener("click",e=>{e.preventDefault();focusInquiry("manual_result");});
  for(const button of document.querySelectorAll("[data-purpose]")){
    button.addEventListener("click",()=>{
      $("pi-purpose").value=button.dataset.purpose;
      document.querySelectorAll("[data-purpose]").forEach(item=>item.setAttribute("aria-pressed",String(item.dataset.purpose===button.dataset.purpose)));
      updateEmailFallback();
      emit("property_purpose_selected",{project_purpose:button.dataset.purpose,entry_point:button.closest(".pi-next-step")?"parcel_result":"services"});
      focusInquiry(button.closest(".pi-next-step")?"parcel_goal":"services");
    });
  }
  function contactMode(){
    const phone=$("pi-contact").value==="Phone";
    $("pi-email").required=!phone;$("pi-phone").required=phone;
    $("pi-email").disabled=phone;$("pi-phone").disabled=!phone;
    $("pi-email-field").hidden=phone;$("pi-phone-field").hidden=!phone;
    $("pi-submit").textContent=phone?"Request a Callback":"Request My Property Follow-Up";
    $("pi-email-note").textContent=phone?"(optional)":"(required)";
    $("pi-phone-note").textContent=phone?"(required)":"(optional)";
    updateEmailFallback();
  }
  $("pi-contact").addEventListener("change",contactMode);
  form.addEventListener("input",updateEmailFallback);
  form.addEventListener("change",updateEmailFallback);
  let started=false;
  form.addEventListener("focusin",()=>{if(!started){started=true;emit("property_inquiry_start");}});
  let submitting=false;
  window.addEventListener("pageshow",()=>{submitting=false;$("pi-submit").disabled=false;$("pi-submit-status").hidden=true;});
  form.addEventListener("submit",e=>{
    if(submitting){e.preventDefault();return;}submitting=true;$("pi-submit").disabled=true;$("pi-submit-status").hidden=false;
    // Standard form POST handles the real delivery. Do not claim success in browser before the provider returns.
    emit("property_inquiry_submit_attempt",{project_purpose:$("pi-purpose").value,lookup_status:demoMode?"manual":lookupState,preferred_contact:$("pi-contact").value});
    try{sessionStorage.setItem("wg_property_inquiry_attempt",JSON.stringify({timestamp:Date.now(),lookup_status:demoMode?"manual":lookupState,project_purpose:$("pi-purpose").value}));}catch(_){}
  });
  $("pi-email-fallback").addEventListener("click",e=>{emit("property_inquiry_email_click");if(emailDraft){e.preventDefault();window.location.href=emailDraft;}});
  for(const button of document.querySelectorAll("[data-purpose]"))button.setAttribute("aria-pressed","false");
  $("pi-purpose").addEventListener("change",()=>document.querySelectorAll("[data-purpose]").forEach(item=>item.setAttribute("aria-pressed",String(item.dataset.purpose===$("pi-purpose").value))));
  $("pi-contact").addEventListener("change",()=>emit("property_contact_method_selected",{preferred_contact:$("pi-contact").value}));
  contactMode();
  try {
    const incoming=sessionStorage.getItem("wg_property_address");
    sessionStorage.removeItem("wg_property_address");
    if(incoming){lookupAddress.value=incoming.slice(0,180);lookup();}
  } catch (_) {}
})();
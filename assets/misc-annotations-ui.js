/* Source-range annotations for the Daily MISC Markdown editor. */
(function (global) {
  'use strict';

  function mount(options) {
    const textarea = options.textarea;
    if (!textarea || textarea.dataset.annotationUi === 'ready') return null;
    textarea.dataset.annotationUi = 'ready';
    const model = global.CadenceMiscAnnotations;
    let annotations=[], text='', timer=0, active=null, pinned=false, hoverId=null, popupAnchor=null;
    let sourceSelection=null, selectionAnchor=null, pendingReanchor=null;
    let editorRecordId=null, editorSelection=null, suppressRestore=false, readingState=null;

    const shell = document.createElement('div'); shell.className = 'misc-source-shell';
    const layer = document.createElement('div'); layer.className = 'misc-source-decoration'; layer.setAttribute('aria-hidden', 'true');
    const parent = textarea.parentNode; parent.insertBefore(shell, textarea); shell.append(layer, textarea); shell.append(make('button', 'misc-selection-pencil', '', { type: 'button', 'aria-label': '添加批注', hidden: true }));
    const selectionButton = shell.querySelector('.misc-selection-pencil');
    if (options.editIcon) selectionButton.innerHTML = options.editIcon;
    const controls = document.createElement('div'); controls.className = 'misc-annotation-controls';
    const mode = make('button', 'ghost-btn', '阅读', { id:'notePreviewToggle', type: 'button', 'aria-pressed': 'false', 'aria-label':'阅读' });
    const listButton = make('button', 'ghost-btn', '批注 0', { type: 'button', 'aria-expanded': 'false' });
    controls.append(mode, listButton); shell.before(controls);
    const status=document.createElement('div');status.className='misc-annotation-status';status.setAttribute('role','status');status.setAttribute('aria-live','polite');controls.after(status);
    const list = document.createElement('div'); list.className = 'misc-annotation-list'; list.hidden = true; controls.after(list);
    const popup = document.createElement('div'); popup.className = 'misc-annotation-popup'; popup.hidden = true; popup.setAttribute('role', 'dialog');
    const popupText=document.createElement('p'),popupEditHolder=document.createElement('span');
    popupEditHolder.innerHTML=options.editButton?options.editButton('','编辑批注'):'<button type="button">编辑</button>';
    const popupEdit=popupEditHolder.firstElementChild,popupPin=make('button','icon-btn misc-pin-action','',{type:'button','aria-label':'固定批注','aria-pressed':'false',title:'固定批注'});
    popupPin.innerHTML='<svg aria-hidden="true" viewBox="0 0 24 24" focusable="false"><path d="m16 3 5 5-3 1-3 3-.8 4H10l-2 2-1-1 2-2v-4l4-1 3-3zM8 17l-4 4"/></svg>';
    popup.append(popupText,popupEdit,popupPin);document.body.append(popup);
    const modal = document.createElement('dialog'); modal.className = 'misc-annotation-dialog';
    const form = document.createElement('form'); form.method = 'dialog'; const title = document.createElement('h3'); title.textContent = '批注';
    const input = document.createElement('textarea'); input.rows = 6; input.setAttribute('aria-label', '批注内容'); input.placeholder = '输入批注';
    const actions = document.createElement('div'); actions.className = 'misc-annotation-actions';
    const removeHolder=document.createElement('span');removeHolder.innerHTML=options.trashButton?options.trashButton('','删除批注'):'<button type="button" class="ghost-btn destructive-action">删除</button>';const remove=removeHolder.firstElementChild,cancel = make('button', 'ghost-btn', '取消', { type: 'button' }), save = make('button', 'primary-btn', '保存', { type: 'submit' });
    actions.append(remove, cancel, save); form.append(title, input, actions); modal.append(form); document.body.append(modal);

    function make(tag, cls, value, attrs) { const node = document.createElement(tag); node.className = cls; if (tag === 'button') node.textContent = value; Object.entries(attrs || {}).forEach(([key, val]) => { if (key === 'hidden') node.hidden = val; else node.setAttribute(key, val); }); return node; }
    function syncGeometry() {
      if(!textarea.offsetWidth)return;
      const css=getComputedStyle(textarea);
      for(const key of ['fontFamily','fontSize','fontWeight','fontStyle','fontVariant','lineHeight','letterSpacing','textAlign','textIndent','textTransform','wordSpacing','paddingTop','paddingRight','paddingBottom','paddingLeft','tabSize','direction','whiteSpace','overflowWrap','wordBreak'])
        layer.style[key]=css[key];
      layer.style.borderWidth=css.borderWidth;
      const number=key=>parseFloat(css[key])||0;
      // clientWidth and clientHeight exclude the native scrollbar; the mirror has no scrollbar.
      layer.style.width=textarea.clientWidth+number('borderLeftWidth')+number('borderRightWidth')+'px';
      layer.style.height=textarea.clientHeight+number('borderTopWidth')+number('borderBottomWidth')+'px';
      layer.scrollTop=textarea.scrollTop;layer.scrollLeft=textarea.scrollLeft;
    }
    const observer=typeof ResizeObserver==='function'?new ResizeObserver(syncGeometry):null;
    if(observer)observer.observe(textarea);
    function draw() { layer.replaceChildren(); const sorted = annotations.filter(a => !a.detached && a.start >= 0 && a.end <= text.length && a.end > a.start).slice().sort((a,b)=>a.start-b.start); let cursor=0; for (const a of sorted) { if (a.start < cursor) continue; layer.append(document.createTextNode(text.slice(cursor,a.start))); const span=document.createElement('span'); span.className='misc-annotated-range'; span.dataset.annotationId=a.id; span.textContent=text.slice(a.start,a.end); layer.append(span); cursor=a.end; } layer.append(document.createTextNode(text.slice(cursor))); layer.classList.toggle('ends-with-newline',text.endsWith('\n')); syncGeometry(); list.replaceChildren(); for (const a of annotations) { const row=document.createElement('div'); row.className='misc-annotation-row'; const snippet=document.createElement('span'); snippet.textContent=a.detached?'原文已变化 · '+(a.quote||''):(text.slice(a.start,a.end)||a.quote||''); const body=document.createElement('span'); body.textContent=a.text; const jump=make('button','ghost-btn',a.detached?'重新定位':'定位',{type:'button'}); jump.onclick=()=>{ if(a.detached){pendingReanchor=a.id;status.textContent='选择新的原文范围后点击批注图标';textarea.focus();return;} textarea.focus(); textarea.setSelectionRange(a.start,a.end); textarea.scrollTop=offsetTop(a.start); };const editHolder=document.createElement('span');editHolder.innerHTML=options.editButton?options.editButton('','编辑批注'):'<button type="button" class="ghost-btn">编辑</button>';const edit=editHolder.firstElementChild;edit.onclick=()=>openEditor(a,sourceRect(a));row.append(snippet,body,jump,edit); list.append(row); } listButton.textContent='批注 '+annotations.length; }
    function offsetTop(index){const before=text.slice(0,index).split('\n').length-1;const line=parseFloat(getComputedStyle(textarea).lineHeight)||24;return Math.max(0,before*line-textarea.clientHeight/2);}
    function setData(value, rows) { text=String(value||''); annotations=Array.isArray(rows)?rows.slice():[]; draw(); }
    function positionPencil(start,end) {
      const walker=document.createTreeWalker(layer,NodeFilter.SHOW_TEXT);
      const range=document.createRange();
      let offset=0, hasStart=false;
      for(let node=walker.nextNode();node;node=walker.nextNode()){
        const limit=offset+node.length;
        if(!hasStart&&start<limit){range.setStart(node,start-offset);hasStart=true;}
        if(hasStart&&end<=limit){range.setEnd(node,end-offset);break;}
        offset=limit;
      }
      const editorBox=textarea.getBoundingClientRect(),shellBox=shell.getBoundingClientRect();
      const visible=[...range.getClientRects()].filter(rect=>rect.width>0&&rect.bottom>editorBox.top&&rect.top<editorBox.bottom);
      const anchor=textarea.selectionDirection==='backward'?visible[0]:visible.at(-1);
      selectionAnchor=anchor||null;
      const clamp=(value,min,max)=>Math.max(min,Math.min(value,max));
      const size=selectionButton.offsetWidth||30;
      selectionButton.style.right='auto';
      selectionButton.style.left=clamp(anchor?anchor.right-shellBox.left+4:textarea.clientWidth-size-6,4,textarea.clientWidth-size-4)+'px';
      selectionButton.style.top=clamp(anchor?anchor.top-shellBox.top-size-3:4,4,textarea.clientHeight-size-4)+'px';
    }
    function selectionChanged() {
      const start=textarea.selectionStart,end=textarea.selectionEnd;
      sourceSelection={start,end};
      const overlap=annotations.find(a=>!a.detached&&start<a.end&&end>a.start);
      const contained=overlap&&start>=overlap.start&&end<=overlap.end;
      selectionButton.hidden=!(end>start&&(!overlap||(!pendingReanchor&&contained)));
      status.textContent=pendingReanchor?'选择新的原文范围后点击批注图标':overlap&&!contained?'所选内容与现有批注部分重叠，请调整范围。':'';
      if(!selectionButton.hidden)positionPencil(start,end);
    }
    function visibleSourceRects(record) {
      const e=[...layer.querySelectorAll('[data-annotation-id]')].find(n=>n.dataset.annotationId===record.id);
      const box=textarea.getBoundingClientRect();
      return e?[...e.getClientRects()].filter(r=>r.bottom>box.top&&r.top<box.bottom&&r.right>box.left&&r.left<box.right):[];
    }
    function sourceRect(record){return visibleSourceRects(record)[0]||null;}
    function placeNear(element,anchor,gap=0) {
      const box=element.getBoundingClientRect(),pad=8;
      const clamp=(n,max)=>Math.max(pad,Math.min(n,max-pad));
      const x=clamp(anchor.left,innerWidth-box.width);
      const below=anchor.bottom+gap,above=anchor.top-box.height-gap;
      const y=below+box.height<=innerHeight-pad?below:above>=pad?above:clamp(below,innerHeight-box.height);
      element.style.left=x+'px';element.style.top=y+'px';
    }
    function show(record,rect) {
      if(!record||pinned||modal.open)return;
      popupAnchor=rect||sourceRect(record);
      if(!popupAnchor)return;
      active=record;
      popupText.textContent=record.text;popup.hidden=false;
      placeNear(popup,popupAnchor);
    }
    function hover(record,rect) {
      if(pinned||modal.open)return;
      if(hoverId===record.id)return;
      leaveHover();
      hoverId=record.id;
      timer=setTimeout(()=>show(record,rect),500);
    }
    function leaveHover(relatedTarget) {
      if(relatedTarget&&popup.contains(relatedTarget))return;
      clearTimeout(timer);hoverId=null;
      hide();
    }
    function hide(){if(!pinned){popup.hidden=true;active=null;popupAnchor=null;}}
    function setPinned(value) {
      pinned=value;
      const label=pinned?'取消固定批注':'固定批注';
      popupPin.setAttribute('aria-pressed',String(pinned));
      popupPin.setAttribute('aria-label',label);popupPin.title=label;
    }
    let savedEditorState=null;
    function openEditor(record,anchor) {
      editorRecordId=record&&record.id||null;
      editorSelection={start:sourceSelection?sourceSelection.start:textarea.selectionStart,end:sourceSelection?sourceSelection.end:textarea.selectionEnd};
      savedEditorState={start:textarea.selectionStart,end:textarea.selectionEnd,scrollTop:textarea.scrollTop};
      title.textContent=record?'编辑批注':'添加批注';
      input.value=record?record.text:'';
      remove.hidden=!record;
      clearTimeout(timer);hoverId=null;setPinned(false);hide();
      modal.classList.toggle('is-anchored',!!anchor);
      modal.showModal();
      if(anchor)placeNear(modal,anchor,6);
      input.focus();
    }
    selectionButton.onclick=()=>{if(pendingReanchor){const record=annotations.find(x=>x.id===pendingReanchor);if(record&&options.reanchor)options.reanchor(record,sourceSelection.start,sourceSelection.end).catch(error=>options.error(error));pendingReanchor=null;status.textContent='';return;}const a=annotations.find(x=>!x.detached&&sourceSelection.start>=x.start&&sourceSelection.end<=x.end);openEditor(a||null,selectionAnchor||selectionButton.getBoundingClientRect());}; popupEdit.onclick=()=>openEditor(active,popupAnchor); popupPin.onclick=()=>setPinned(!pinned);
    listButton.onclick=()=>{list.hidden=!list.hidden;listButton.setAttribute('aria-expanded',String(!list.hidden));};
    mode.onclick=()=> {
      const reading=mode.getAttribute('aria-pressed')!=='true';
      clearTimeout(timer);hoverId=null;setPinned(false);hide();
      if(reading)readingState={start:textarea.selectionStart,end:textarea.selectionEnd,scrollTop:textarea.scrollTop};
      setReadingMode(reading);
      if(reading&&options.renderPreview)options.renderPreview();
      if(!reading) {
        syncGeometry();
        if(readingState){textarea.setSelectionRange(readingState.start,readingState.end);textarea.scrollTop=readingState.scrollTop;readingState=null;}
        textarea.focus({preventScroll:true});
      }
    };
    function setReadingMode(reading) {
      const label=reading?'返回编辑':'阅读';
      mode.classList.toggle('edit-action',reading);
      mode.setAttribute('aria-pressed',String(reading));
      mode.setAttribute('aria-label',label);mode.title=label;
      if(reading&&options.editIcon)mode.innerHTML=options.editIcon;
      else mode.textContent=label;
      textarea.readOnly=reading;shell.hidden=reading;
      if(options.preview)options.preview.hidden=!reading;
    }
    async function commit(){const value=input.value;const target=editorRecordId&&annotations.find(a=>a.id===editorRecordId);if(target){if(!value.trim()){if(!await options.confirm('批注内容为空，确认删除？'))return;await options.save(annotations.filter(a=>a.id!==target.id));}else await options.save(annotations.map(a=>a.id===target.id?Object.assign({},a,{text:value}):a));}else if(value.trim()){const sel=editorSelection;if(sel&&sel.end>sel.start)await options.create(value,sel.start,sel.end);}modal.close();}
    form.onsubmit=event=>{event.preventDefault();commit().catch(error=>options.error(error));};
    cancel.onclick=()=>modal.close();input.addEventListener('keydown',event=>{if(event.key==='Enter'&&event.ctrlKey&&!event.isComposing&&event.keyCode!==229){event.preventDefault();commit().catch(error=>options.error(error));}});
    remove.onclick=async()=>{const target=editorRecordId&&annotations.find(a=>a.id===editorRecordId);if(!target)return;if(!await options.confirm('删除这条批注？'))return;await options.save(annotations.filter(a=>a.id!==target.id));modal.close();};
    modal.onclose=()=>{editorRecordId=null;editorSelection=null;active=null;if(savedEditorState){const state=savedEditorState;savedEditorState=null;if(!suppressRestore){textarea.setSelectionRange(Math.min(state.start,textarea.value.length),Math.min(state.end,textarea.value.length));textarea.scrollTop=state.scrollTop;}suppressRestore=false;}};
    textarea.addEventListener('input',()=>{text=textarea.value;draw();selectionChanged();});
    ['select','keyup','click','mouseup'].forEach(type=>textarea.addEventListener(type,selectionChanged));
    textarea.addEventListener('pointermove',event=>{
      const {clientX:x,clientY:y}=event;
      for(const a of annotations) {
        if(a.detached)continue;
        const rect=visibleSourceRects(a).find(r=>x>=r.left&&x<r.right&&y>=r.top&&y<r.bottom);
        if(rect){hover(a,rect);return;}
      }
      leaveHover();
    });
    textarea.addEventListener('pointerleave',event=>leaveHover(event.relatedTarget));
    textarea.addEventListener('scroll',()=>{syncGeometry();leaveHover();if(!selectionButton.hidden&&sourceSelection)positionPencil(sourceSelection.start,sourceSelection.end);});
    // In edit mode the textarea owns input; the mirror supplies fragment bounds only.
    // In reading mode the real rendered spans receive pointer events.
    if(options.preview) {
      const markAt=target=>target?.closest?.('[data-annotation-id]');
      options.preview.addEventListener('pointerover',event=>{
        const mark=markAt(event.target),record=mark&&annotations.find(a=>a.id===mark.dataset.annotationId);
        if(record)hover(record,mark.getBoundingClientRect());
      });
      options.preview.addEventListener('pointerout',event=>{
        const from=markAt(event.target),to=markAt(event.relatedTarget);
        if(from&&from.dataset.annotationId!==to?.dataset.annotationId)leaveHover(event.relatedTarget);
      });
      options.preview.addEventListener('click',event=>{
        const mark=markAt(event.target),record=mark&&annotations.find(a=>a.id===mark.dataset.annotationId);
        if(!record)return;
        event.preventDefault();
        sourceSelection={start:record.start,end:record.end};
        openEditor(record,mark.getBoundingClientRect());
      });
    }
    popup.addEventListener('pointerleave',event=>leaveHover(event.relatedTarget));
    function editMode(){
      clearTimeout(timer);hoverId=null;setPinned(false);hide();pendingReanchor=null;
      readingState=null;list.hidden=true;listButton.setAttribute('aria-expanded','false');
      if(modal.open){suppressRestore=true;modal.close();}
      setReadingMode(false);
    }
    const onEscape=event=>{if(event.key==='Escape'&&!popup.hidden){setPinned(false);leaveHover();}};
    global.addEventListener('keydown',onEscape);
    return {setData,edit:editMode,get annotations(){return annotations.slice();},destroy(){
      clearTimeout(timer);observer?.disconnect();global.removeEventListener('keydown',onEscape);
      shell.remove();controls.remove();status.remove();list.remove();popup.remove();modal.remove();
      textarea.dataset.annotationUi='';
    }};
  }
  global.CadenceMiscAnnotationsUI={mount};
})(window);

var state={view:'overview',paused:false,characters:[
{name:'林舟',job:'调查员',hp:11,maxHp:12,san:58,maxSan:65,initial:'林',color:'',tags:['侦查','图书馆使用'],status:'行动中'},
{name:'艾琳',job:'医生',hp:9,maxHp:10,san:62,maxSan:70,initial:'艾',color:'purple',tags:['急救','医学'],status:'行动中'},
{name:'顾言',job:'记者',hp:8,maxHp:11,san:47,maxSan:60,initial:'顾',color:'gold',tags:['话术','摄影'],status:'受伤'}],
rolls:[{expr:'侦查 · 1d100',detail:'林舟 · 困难成功',value:32},{expr:'急救 · 1d100',detail:'艾琳 · 普通成功',value:48},{expr:'闪避 · 1d100',detail:'顾言 · 失败',value:79}],
messages:[{who:'ai',name:'AI 主持人',avatar:'✦',text:'雾港的潮气贴在你们的脸上。仓库门上的铁锁还在滴水，像是刚刚有人用过。林舟，你手里的信纸开始发烫。',meta:'演示叙事 · 21:36'},{who:'user',name:'林舟',avatar:'林',text:'我仔细观察潮湿的信纸，寻找隐藏的字迹。',meta:'21:37'},{who:'ai',name:'AI 主持人',avatar:'✦',text:'你将信纸举到远处的煤油灯下。水痕晕开的地方，浮出一串细小的数字：03-17-09。与此同时，仓库里传来木箱挪动的声音。',meta:'演示叙事 · 21:37'}],
activity:[{icon:'⬡',tone:'teal',title:'林舟完成了「侦查」检定',meta:'迷雾中的旧日来信 · 困难成功',time:'12 分钟前'},{icon:'✦',tone:'purple',title:'AI 主持人推进了场景',meta:'雾港码头 · 潮声里有第二个脚步声',time:'25 分钟前'},{icon:'♙',tone:'',title:'顾言的 SAN 值发生变化',meta:'60 → 47 · 原因：未知低语',time:'41 分钟前'}],
logs:[['21:37','叙事','林舟观察信纸，发现数字线索 03-17-09。'],['21:36','系统','场景推进：雾港码头 → 仓库外。'],['21:33','检定','林舟 · 侦查 32/55 · 困难成功。'],['21:29','叙事','远处的汽笛只响了一半，码头陷入寂静。'],['21:21','系统','第 03 场示例记录，本地角色演示。'],['20:58','检定','顾言 · 聆听 79/40 · 失败。']],
modules:[{label:'COC 7TH · 调查',title:'迷雾中的旧日来信',desc:'一封没有寄件人的信，把你们带到雾港。',meta:'进行中 · 第 03 场'},{label:'COC 7TH · 城市',title:'午夜图书馆',desc:'闭馆后仍亮着灯的阅览室，藏着谁的名字？',meta:'待开启 · 4-6 人'},{label:'自定义 · 短篇',title:'失落的调查报告',desc:'十年前被删去的最后一页，今晚重新出现。',meta:'待开启 · 2-4 人'},{label:'COC 7TH · 海上',title:'深海回声',desc:'船底传来敲击声，但所有人都在甲板上。',meta:'草稿 · 3-5 人'}]};
var settings={playerName:'林舟',aiStyle:'suspense',aiMode:'api'};
var aiRuntime={status:null,statusError:'',accessToken:'',busy:false,testBusy:false,verified:false,testFeedback:'',testTone:'',retry:null,chatController:null};
var $=function(s){return document.querySelector(s)}, $$=function(s){return Array.from(document.querySelectorAll(s))};
function esc(v){return String(v).replace(/[&<>\"]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','\"':'&quot;'}[c]})}
function toast(msg){var e=$('#toast');e.textContent=msg;e.classList.add('show');clearTimeout(window.__toast);window.__toast=setTimeout(function(){e.classList.remove('show')},2400)}
function writeLocalData(key,value){try{localStorage.setItem(key,JSON.stringify(value));return true}catch(error){toast('浏览器存储不可用或空间不足，本次更改未保存。页面内的数据仍可继续使用，请及时导出团日志。');return false}}
function save(){return writeLocalData('tavern-state',{characters:state.characters,rolls:state.rolls,messages:state.messages,logs:state.logs})}
function renderActivity(){ $('#activityList').innerHTML=state.activity.map(function(a){return '<div class="activity-item"><div class="activity-icon '+a.tone+'">'+a.icon+'</div><div class="activity-copy"><div class="activity-title">'+a.title+'</div><div class="activity-meta">'+a.meta+'</div></div><div class="activity-time">'+a.time+'</div></div>'}).join('') }
function renderParty(){ $('#partyList').innerHTML=state.characters.map(function(c){var bg=c.color==='purple'?'#eae7f9':c.color==='gold'?'#f3e5d1':'#dcece3';return '<div class="party-item"><div class="party-avatar '+c.color+'" style="background:'+bg+'">'+esc(c.initial)+'</div><div class="party-copy"><div class="party-name">'+esc(c.name)+'</div><div class="party-role">'+esc(c.job)+'</div></div><div class="party-status">'+esc(c.status)+'</div></div>'}).join('') }
function renderRolls(){var h=state.rolls.slice(0,4).map(function(r){return '<div class="roll-item"><span class="roll-expr">'+esc(r.expr)+'</span><span class="roll-value">'+r.value+'</span></div>'}).join('');$('#rollList').innerHTML=h||'<span class="empty-mini">还没有掷骰记录</span>';$('#diceHistoryList').innerHTML=state.rolls.map(function(r){return '<div class="history-row"><div><div class="history-expr">'+esc(r.expr)+'</div><div class="history-detail">'+esc(r.detail)+'</div></div><div class="history-value">'+r.value+'</div></div>'}).join('')||'<span class="empty-mini">还没有掷骰记录</span>'}
function renderMessages(){$('#chatMessages').innerHTML=state.messages.map(function(m){return '<div class="message '+m.who+'"><div class="message-avatar">'+esc(m.avatar)+'</div><div><div class="message-bubble">'+esc(m.text)+'</div><div class="message-meta">'+esc(m.name)+' · '+esc(m.meta||'')+'</div></div></div>'}).join('');var e=$('#chatMessages');e.scrollTop=e.scrollHeight}
function renderCharacters(){$('#characterGrid').innerHTML=state.characters.map(function(c,i){return '<div class="character-card"><div class="character-banner '+c.color+'"><div class="character-initial">'+esc(c.initial)+'</div></div><div class="character-body"><div class="character-name">'+esc(c.name)+'</div><div class="character-job">'+esc(c.job)+'</div><div class="character-stats"><div class="bar-wrap">HP <strong>'+c.hp+'/'+c.maxHp+'</strong><div class="stat-bar"><span style="width:'+(c.hp/c.maxHp*100)+'%"></span></div></div><div class="bar-wrap">SAN <strong>'+c.san+'/'+c.maxSan+'</strong><div class="stat-bar san"><span style="width:'+(c.san/c.maxSan*100)+'%"></span></div></div></div><div class="character-tags">'+c.tags.map(function(t){return '<span class="tag">'+esc(t)+'</span>'}).join('')+'</div><div class="character-footer"><span class="party-status">● '+esc(c.status)+'</span><button class="edit-link" data-edit-char="'+i+'">编辑角色</button></div></div></div>'}).join('')}
function renderModules(){$('#moduleGrid').innerHTML=state.modules.map(function(m){return '<div class="module-card"><div class="module-label">'+m.label+'</div><div class="module-title">'+m.title+'</div><div class="module-desc">'+m.desc+'</div><div class="module-meta"><span>'+m.meta+'</span><span>→</span></div></div>'}).join('')}
function renderLogs(){$('#logList').innerHTML=state.logs.map(function(r){return '<div class="log-item"><div class="log-date">'+r[0]+'</div><div class="log-type">'+r[1]+'</div><div class="log-copy">'+esc(r[2])+'</div></div>'}).join('')}
function renderAll(){renderActivity();renderParty();renderRolls();renderMessages();renderCharacters();renderModules();renderLogs()}
function openView(view){state.view=view;$$('.view').forEach(function(v){v.classList.toggle('active-view',v.id==='view-'+view)});$$('.nav-item').forEach(function(n){n.classList.toggle('active',n.dataset.view===view)});var labels={overview:'总览',campaign:'跑团房间',characters:'角色卡',dice:'骰子工具',modules:'模组库',logs:'团日志',settings:'助手设置'};$('#pageTitle').textContent=labels[view]||'总览';$('.sidebar').classList.remove('open');window.scrollTo({top:0,behavior:'smooth'})}
function parseDice(expr){var m=String(expr).trim().toLowerCase().match(/^(\d+)d(\d+)([+-]\d+)?$/);if(!m)return null;var count=Math.min(Number(m[1]),30),sides=Number(m[2]),mod=Number(m[3]||0);if(!count||!sides||sides>1000)return null;var values=Array.from({length:count},function(){return Math.floor(Math.random()*sides)+1});return {values:values,mod:mod,total:values.reduce(function(a,b){return a+b},0)+mod}}
function roll(expr,fromChat){var p=parseDice(expr);if(!p){toast('表达式示例：1d100 或 2d6+3');return}var detail=p.values.join(' + ')+(p.mod?(p.mod>0?' + ':' ')+p.mod:'');state.rolls.unshift({expr:expr,detail:(fromChat?'聊天指令':'骰子工具')+' · '+detail,value:p.total});state.rolls=state.rolls.slice(0,12);$('#diceResult').textContent=p.total;$('#diceDetail').textContent=detail;renderRolls();save();toast('掷出了 '+p.total+' 点')}
function aiReply(){var styles={suspense:['你把信纸贴近灯焰，数字的边缘开始融化，组成一扇门的轮廓。门后传来潮湿的呼吸声。','守夜人沉默了很久，才指向仓库二层：那里每隔十分钟，会亮起一盏没有灯芯的灯。','你刚踏出一步，码头下方的水面便同时浮起三圈涟漪。有什么东西听见了你的名字。'],light:['仓库里传来一声巨响。一只猫顶着空罐头钻出来，守夜人尴尬地清了清嗓子：真正的线索在二楼。','你翻开笔记，夹页里掉出一张收据。老板用夸张的笔迹写着：欠一杯热可可，以及一个解释。'],epic:['雾幕向两侧分开，古老灯塔的光越过沉睡的海港。命运的钟声响起，第一道封印正在松动。','当你触碰信纸，群星的倒影在墨迹中苏醒。远方传来誓言的回声，等待回应的人终于踏上归途。']};var replies=styles[settings.aiStyle]||styles.suspense;return replies[Math.floor(Math.random()*replies.length)]}
function persistSettings(){return writeLocalData('tavern-settings',{playerName:settings.playerName,aiStyle:settings.aiStyle,aiMode:settings.aiMode})}
function aiConfigMessage(){if(aiRuntime.statusError)return aiRuntime.statusError;if(!aiRuntime.status)return '正在读取服务端配置…';if(!aiRuntime.status.configured)return aiRuntime.status.message||'服务端尚未配置 AI。请按部署文档设置 API 密钥与站点访问口令，再重启服务。';if(state.paused)return '当前场次已暂停，请继续场次后再使用真实 AI。';if(!aiRuntime.accessToken)return '服务端已配置，尚未测试。请填写站点访问口令，再测试连接或发送行动。';return aiRuntime.verified?'最近一次真实 AI 请求成功。API 密钥由服务端保管。':'服务端已配置，尚未测试实际连接。可点击测试，或直接发送行动。'}
function renderAiState(){
  var demo=settings.aiMode==='demo',status=aiRuntime.status,notice=$('#aiStatusNotice');
  $('#aiMode').value=settings.aiMode;
  $('#aiMode').disabled=aiRuntime.busy;
  $('#aiModeBadge').textContent=demo?'本地演示':'真实 AI';
  $('#aiBaseUrl').value=status?status.baseUrl:'未读取到服务端配置';
  $('#aiModel').value=status?status.model:'未读取到服务端配置';
  notice.textContent=aiRuntime.testFeedback||(demo?'当前使用本地预设模板，不会调用 AI API。切换为真实 AI 后，需填写站点访问口令。':aiConfigMessage());
  notice.className='notice ai-config-status'+(aiRuntime.testTone?' is-'+aiRuntime.testTone:(!demo&&(aiRuntime.statusError||(status&&!status.configured))?' is-error':''));
  $('#chatEngineStatus').textContent=state.paused?'场次已暂停':(demo?'本地演示 · 预设叙事模板':('真实 AI · '+(aiRuntime.verified?'最近请求成功':status&&status.configured?'服务端已配置，尚未测试':'等待服务端配置')));
  $('#sendMessage').disabled=aiRuntime.busy;
  $('#sendMessage').innerHTML=aiRuntime.busy?'生成中…':'发送 <span>↗</span>';
  $('#chatMessages').setAttribute('aria-busy',aiRuntime.busy?'true':'false');
  $('#chatProgress').classList.toggle('hidden',!aiRuntime.busy);
  $('#chatProgress').textContent=demo?'正在准备演示叙事…':'AI 主持人正在生成叙事，请稍候…';
  $$('[data-prompt]').forEach(function(button){button.disabled=aiRuntime.busy});
  $('#testAiBtn').disabled=aiRuntime.busy||aiRuntime.testBusy||state.paused;
  $('#testAiBtn').textContent=aiRuntime.testBusy?'正在测试连接…':'测试 AI 连接';
}
function showChatError(message,canRetry){$('#chatErrorText').textContent=message;$('#retryAiBtn').classList.toggle('hidden',!canRetry);$('#chatError').classList.remove('hidden')}
function clearChatError(){$('#chatError').classList.add('hidden')}
async function loadAiStatus(){
  var controller=typeof AbortController!=='undefined'?new AbortController():null;
  var timer=controller?setTimeout(function(){controller.abort()},10000):null;
  try{
    var response=await fetch('/api/ai/status',{cache:'no-store',signal:controller?controller.signal:undefined});
    if(!response.ok)throw new Error('无法读取 AI 服务状态。');
    var data=await response.json();
    if(!data||typeof data.configured!=='boolean'||typeof data.model!=='string'||typeof data.baseUrl!=='string')throw new Error('服务端状态格式不正确。');
    aiRuntime.status={configured:data.configured,model:data.model,baseUrl:data.baseUrl,message:typeof data.message==='string'?data.message:''};
    aiRuntime.statusError='';
  }catch(error){
    aiRuntime.status=null;
    aiRuntime.statusError=location.protocol==='file:'?'请通过 npm start 或宝塔 Node 项目访问本站，不能直接打开 HTML 文件调用 AI。':'无法读取 AI 服务状态。请确认 Node 服务已启动，且反向代理包含 /api 路径；然后点击测试重试。';
  }finally{if(timer)clearTimeout(timer);renderAiState()}
  return aiRuntime.status;
}
async function requestAi(path,payload,kind){
  if(state.paused)throw new Error('当前场次已暂停，请继续场次后再使用真实 AI。');
  if(typeof AbortController==='undefined')throw new Error('当前浏览器不支持请求超时控制，请使用较新的浏览器。');
  var controller=new AbortController(),timedOut=false;
  if(kind==='chat')aiRuntime.chatController=controller;
  var timer=setTimeout(function(){timedOut=true;controller.abort()},120000);
  try{
    var response=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+aiRuntime.accessToken},body:JSON.stringify(payload),signal:controller.signal});
    var data;
    try{data=await response.json()}catch(error){throw new Error('服务端未返回有效 JSON，请检查 Node 服务和反向代理配置。')}
    if(!response.ok){var detail=data&&data.error&&data.error.message;throw new Error(typeof detail==='string'?detail:'AI 请求失败（HTTP '+response.status+'），请稍后重试。')}
    return data;
  }catch(error){
    if(timedOut)throw new Error('AI 请求超过 120 秒，行动已保留。可稍后重试，或检查服务端超时设置。');
    if(error.name==='AbortError')throw new Error(state.paused?'场次已暂停，本次请求已取消，行动已保留。':'请求已取消，行动已保留。');
    if(error instanceof TypeError)throw new Error('无法连接本站 AI 服务，请检查网络、Node 服务和 /api 反向代理。');
    throw error;
  }finally{clearTimeout(timer);if(kind==='chat')aiRuntime.chatController=null}
}
function chatContext(){return {campaign:$('.campaign-select strong').textContent.trim(),scene:$('.scene-side h3').textContent.trim()+'：'+$('.scene-side p').textContent.trim(),characters:state.characters.map(function(c){return {name:c.name,job:c.job,hp:c.hp,maxHp:c.maxHp,san:c.san,maxSan:c.maxSan,tags:c.tags,status:c.status}})}}
function apiMessages(currentMessage){
  if(!currentMessage||typeof currentMessage.text!=='string'||!currentMessage.text.trim()||currentMessage.text.length>6000)throw new Error('当前行动须为 1 至 6000 字符，请编辑后重新发送。');
  var messages=[{role:'user',content:currentMessage.text}],total=currentMessage.text.length;
  var marker='[历史消息过长，以下仅保留末尾内容]\n';
  for(var i=state.messages.length-1;i>=0&&messages.length<20;i--){
    var m=state.messages[i];
    if(m===currentMessage||(m.who!=='user'&&m.who!=='ai'))continue;
    if(m.mode==='demo'||(m.who==='ai'&&/演示叙事/.test(m.meta||'')))continue;
    if(m.who==='user'&&m.replyState&&m.replyState!=='complete')continue;
    if(typeof m.text!=='string'||!m.text.trim())continue;
    var content=m.text;
    if(content.length>6000)content=marker+content.slice(-(6000-marker.length)).replace(/^[\uDC00-\uDFFF]/,'');
    if(total+content.length>40000)break;
    messages.unshift({role:m.who==='ai'?'assistant':'user',content:content});total+=content.length;
  }
  return messages;
}
async function testAiConnection(){
  if(aiRuntime.busy||aiRuntime.testBusy)return;
  if(state.paused){aiRuntime.testFeedback='当前场次已暂停，请先继续场次后再测试。';aiRuntime.testTone='error';renderAiState();return}
  if(!aiRuntime.accessToken){aiRuntime.testFeedback='请先填写站点访问口令。此口令由部署者设置，不是 AI 平台的 API Key。';aiRuntime.testTone='error';renderAiState();$('#siteAccessToken').focus();return}
  aiRuntime.testBusy=true;aiRuntime.testFeedback='正在检查配置并发送最小测试请求…';aiRuntime.testTone='pending';renderAiState();
  try{
    var status=await loadAiStatus();
    if(!status||!status.configured)throw new Error(aiConfigMessage());
    var data=await requestAi('/api/ai/test',{},'test');
    if(!data||data.ok!==true)throw new Error('服务端未确认测试成功，请检查 AI 配置。');
    aiRuntime.verified=true;aiRuntime.testFeedback='连接测试成功，模型：'+(typeof data.model==='string'?data.model:status.model)+'。';aiRuntime.testTone='success';
  }catch(error){aiRuntime.verified=false;aiRuntime.testFeedback=error.message;aiRuntime.testTone='error'}
  finally{aiRuntime.testBusy=false;renderAiState()}
}
async function sendChat(text){
  var value=(typeof text==='string'?text:$('#chatInput').value).trim();
  if(!value)return;
  if(/^\.?(r|roll)\s+/i.test(value)){roll(value.replace(/^\.?(r|roll)\s+/i,''),true);$('#chatInput').value='';return}
  if(aiRuntime.busy){toast('请等待当前叙事生成完成');return}
  $('#chatInput').value=value;
  if(value.length>6000){showChatError('本次行动为 '+value.length+' 字符，超过 6000 字符上限。输入已保留，请缩短后重新发送。',false);return}
  if(state.paused){showChatError('当前场次已暂停，请先点击“继续场次”。行动已保留。',!!aiRuntime.retry);return}
  var mode=settings.aiMode;
  if(mode==='api'){
    if(!aiRuntime.status||!aiRuntime.status.configured){showChatError(aiConfigMessage(),!!aiRuntime.retry);return}
    if(!aiRuntime.accessToken){showChatError('请先到助手设置填写站点访问口令，再发送行动。AI API 密钥只在服务端配置。',!!aiRuntime.retry);return}
    if(aiRuntime.testBusy){showChatError('正在测试 AI 连接，请等待测试完成后再发送。行动已保留。',!!aiRuntime.retry);return}
  }
  var userMessage=aiRuntime.retry&&aiRuntime.retry.text===value?aiRuntime.retry.userMessage:null;
  if(!userMessage){userMessage={who:'user',name:settings.playerName,avatar:settings.playerName.slice(0,1),text:value,meta:'刚刚',mode:mode};state.messages.push(userMessage);state.logs.unshift(['刚刚','叙事',settings.playerName+'：'+value])}
  userMessage.mode=mode;userMessage.replyState='pending';
  aiRuntime.busy=true;aiRuntime.retry=null;clearChatError();renderMessages();renderLogs();renderAiState();save();
  try{
    var reply,model='';
    if(mode==='api'){
      var data=await requestAi('/api/chat',{messages:apiMessages(userMessage),context:chatContext(),style:settings.aiStyle},'chat');
      if(!data||data.mode!=='api'||typeof data.reply!=='string'||!data.reply.trim())throw new Error('服务端没有返回有效 AI 叙事。行动已保留，请重试。');
      reply=data.reply;model=typeof data.model==='string'?data.model:'';aiRuntime.verified=true;aiRuntime.testFeedback='';aiRuntime.testTone='';
    }else{await new Promise(function(resolve){setTimeout(resolve,550)});reply=aiReply()}
    if(state.paused)throw new Error('场次已暂停，本次叙事未写入，行动已保留。');
    userMessage.replyState='complete';
    state.messages.push({who:'ai',name:'AI 主持人',avatar:'✦',text:reply,meta:(mode==='api'?'真实 AI'+(model?' · '+model:''):'演示叙事')+' · 刚刚',mode:mode});
    state.logs.unshift(['刚刚','叙事','AI 主持人（'+(mode==='api'?'真实 AI':'本地演示')+'）推进了场景。']);
    if($('#chatInput').value.trim()===value)$('#chatInput').value='';
  }catch(error){
    userMessage.replyState='failed';aiRuntime.retry={text:value,userMessage:userMessage};
    if(mode==='api'){aiRuntime.verified=false;aiRuntime.testFeedback='';aiRuntime.testTone=''}
    showChatError(error.message||'生成失败，行动已保留。',true);
  }finally{aiRuntime.busy=false;renderMessages();renderLogs();renderAiState();save()}
}
document.addEventListener('DOMContentLoaded',function(){try{var saved=JSON.parse(localStorage.getItem('tavern-state'));if(saved)Object.assign(state,saved)}catch(e){}try{var storedSettings=JSON.parse(localStorage.getItem('tavern-settings'));if(storedSettings&&typeof storedSettings==='object'){if(typeof storedSettings.playerName==='string')settings.playerName=storedSettings.playerName.trim().slice(0,20)||'林舟';if(['suspense','light','epic'].indexOf(storedSettings.aiStyle)!==-1)settings.aiStyle=storedSettings.aiStyle;if(['api','demo'].indexOf(storedSettings.aiMode)!==-1)settings.aiMode=storedSettings.aiMode;persistSettings()}}catch(e){}$('#playerName').value=settings.playerName;$('#aiStyle').value=settings.aiStyle;renderAll();renderAiState();loadAiStatus();
$('#siteAccessToken').addEventListener('input',function(){aiRuntime.accessToken=this.value.trim();aiRuntime.verified=false;aiRuntime.testFeedback='';aiRuntime.testTone='';renderAiState()});
$('#aiMode').addEventListener('change',function(){settings.aiMode=this.value==='demo'?'demo':'api';aiRuntime.testFeedback='';aiRuntime.testTone='';persistSettings();renderAiState();clearChatError()});
$('#testAiBtn').addEventListener('click',testAiConnection);
$('#retryAiBtn').addEventListener('click',function(){if(aiRuntime.retry)sendChat(aiRuntime.retry.text)});
$('#chatAiSettingsBtn').addEventListener('click',function(){openView('settings');$('#siteAccessToken').focus()});
$('#switchDemoBtn').addEventListener('click',function(){if(aiRuntime.busy)return;settings.aiMode='demo';aiRuntime.testFeedback='';aiRuntime.testTone='';persistSettings();renderAiState();if(aiRuntime.retry)showChatError('已切换本地演示。点击“重试本次行动”将使用预设叙事模板继续。',true);else clearChatError();toast('已切换为本地演示模式')});
$$('.nav-item').forEach(function(b){b.addEventListener('click',function(){openView(b.dataset.view)})});$$('[data-view-target]').forEach(function(b){b.addEventListener('click',function(){openView(b.dataset.viewTarget)})});$('#mobileMenu').addEventListener('click',function(){$('.sidebar').classList.toggle('open')});
$('#createCampaignBtn').addEventListener('click',function(){$('#campaignModal').classList.remove('hidden')});$$('[data-close-modal]').forEach(function(b){b.addEventListener('click',function(){b.closest('.modal-backdrop').classList.add('hidden')})});$$('.modal-backdrop').forEach(function(m){m.addEventListener('click',function(e){if(e.target===m)m.classList.add('hidden')})});$('#confirmCampaignBtn').addEventListener('click',function(){var name=$('#newCampaignName').value.trim()||'无名冒险';$('.campaign-select strong').textContent=name;$('#campaignModal').classList.add('hidden');openView('campaign');toast('战役「'+name+'」已创建')});
$('#addCharacterBtn').addEventListener('click',function(){$('#characterModal').classList.remove('hidden')});$('#confirmCharacterBtn').addEventListener('click',function(){var name=$('#newCharName').value.trim();if(!name){toast('请先填写角色姓名');return}var hp=Number($('#newCharHp').value)||10,san=Number($('#newCharSan').value)||55;state.characters.push({name:name,job:$('#newCharJob').value.trim()||'调查员',hp:hp,maxHp:hp,san:san,maxSan:san,initial:name.slice(0,1),color:'gold',tags:['新角色'],status:'待命'});$('#characterModal').classList.add('hidden');renderAll();save();toast(name+' 已加入调查小队')});
$('#sendMessage').addEventListener('click',function(){sendChat()});$('#chatInput').addEventListener('keydown',function(e){if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();sendChat()}});$$('[data-prompt]').forEach(function(b){b.addEventListener('click',function(){sendChat(b.dataset.prompt)})});$$('[data-roll]').forEach(function(b){b.addEventListener('click',function(){roll(b.dataset.roll,true)})});
$('#rollDiceBtn').addEventListener('click',function(){roll($('#diceInput').value)});$$('[data-dice]').forEach(function(b){b.addEventListener('click',function(){$('#diceInput').value=b.dataset.dice;roll(b.dataset.dice)})});$('#clearRollsBtn').addEventListener('click',function(){state.rolls=[];renderRolls();save();toast('已清空本场掷骰记录')});
$('#pauseBtn').addEventListener('click',function(){state.paused=!state.paused;$('#pauseBtn').textContent=state.paused?'▶ 继续场次':'Ⅱ 暂停场次';if(state.paused&&aiRuntime.chatController)aiRuntime.chatController.abort();renderAiState();toast(state.paused?'场次已暂停':'场次已继续')});$('#endSessionBtn').addEventListener('click',function(){if(confirm('结束本场后仍可在团日志中查看记录，确定结束吗？')){toast('本场已结束，记录已保存');openView('logs')}});
$('#exportLogsBtn').addEventListener('click',function(){var md='# 迷雾中的旧日来信\n\n'+state.logs.map(function(r){return '- **'+r[0]+' · '+r[1]+'** '+r[2]}).join('\n');var a=document.createElement('a');a.href=URL.createObjectURL(new Blob([md],{type:'text/markdown'}));a.download='迷雾中的旧日来信-团日志.md';a.click();toast('Markdown 日志已导出')});
$('#saveSettingsBtn').addEventListener('click',function(){settings.playerName=$('#playerName').value.trim().slice(0,20)||'林舟';settings.aiStyle=$('#aiStyle').value;settings.aiMode=$('#aiMode').value==='demo'?'demo':'api';$('#playerName').value=settings.playerName;var savedPreferences=persistSettings();renderAiState();if(savedPreferences)toast('偏好设置已保存；站点口令仅在本次页面中使用')});$('#newModuleBtn').addEventListener('click',function(){toast('导入模组功能将在下一版开放')});
document.addEventListener('click',function(e){var b=e.target.closest('[data-edit-char]');if(b){var c=state.characters[Number(b.dataset.editChar)],hp=prompt('修改 '+esc(c.name)+' 的 HP',c.hp);if(hp!==null){c.hp=Math.max(0,Math.min(c.maxHp,Number(hp)||c.hp));renderAll();save();toast(c.name+' 的状态已更新')}}});
});

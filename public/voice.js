// Web Speech controls are optional; dictated text is never submitted automatically.
export function mountVoice({input, record, speak, language, status, getReply, browser=globalThis}) {
  const Recognition=browser.SpeechRecognition||browser.webkitSpeechRecognition;
  const canSpeak=!!browser.speechSynthesis&&!!browser.SpeechSynthesisUtterance;
  let active;
  record.disabled=!Recognition;speak.disabled=!canSpeak;
  if(!Recognition)status.textContent='Voice input unavailable in this browser; type your request.';
  record.addEventListener('click',()=>{
    if(!Recognition)return;
    if(active){active.stop();return;}
    try {
      const recognition=new Recognition();
      active=recognition;recognition.lang=language.value;recognition.interimResults=false;recognition.continuous=false;
      record.textContent='Stop listening';record.setAttribute('aria-pressed','true');
      status.textContent='Listening… review the transcript before sending.';
      recognition.onresult=event=>{
        const transcript=Array.from(event.results).map(result=>result[0].transcript).join(' ').trim();
        if(transcript){input.value=transcript.slice(0,1200);input.focus();status.textContent='Transcript ready. Review it, then send.';}
      };
      recognition.onerror=()=>{status.textContent='Could not recognize speech. You can type instead.';};
      recognition.onend=()=>{active=null;record.textContent='Speak';record.setAttribute('aria-pressed','false');};
      recognition.start();
    } catch {
      active=null;record.textContent='Speak';record.setAttribute('aria-pressed','false');status.textContent='Voice input could not start; type your request.';
    }
  });
  speak.addEventListener('click',()=>{
    const reply=getReply();
    if(!canSpeak||!reply){status.textContent='No Genie reply to read yet.';return;}
    browser.speechSynthesis.cancel();
    const utterance=new browser.SpeechSynthesisUtterance(reply);
    utterance.lang=language.value;
    browser.speechSynthesis.speak(utterance);
  });
}

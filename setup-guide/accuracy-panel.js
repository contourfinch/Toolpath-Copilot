initializeAccuracySection();
function initializeAccuracySection(){
  const panel=ui('stock-accuracy-panel'), guideButton=ui('guide-section'), accuracyButton=ui('accuracy-section');
  const frame=ui('stock-accuracy-frame'), main=panel.closest('main');
  const show=active=>{
    panel.hidden=!active;
    main.classList.toggle('accuracy-open',active);
    guideButton.setAttribute('aria-pressed',String(!active));
    accuracyButton.setAttribute('aria-pressed',String(active));
    if(active&&!frame.hasAttribute('srcdoc')){
      const bytes=Uint8Array.from(atob(DATA.stock_accuracy.html_base64),c=>c.charCodeAt(0));
      const overlay=new TextDecoder().decode(bytes);
      const policy='<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'; img-src data:; connect-src \'none\'; object-src \'none\'; base-uri \'none\'; form-action \'none\'">';
      frame.srcdoc=overlay.replace(/<head\s*>/i,head=>head+policy);
    }
  };
  const navigate=active=>{
    show(active);
    window.location.hash=active?'accuracy':'setup';
  };
  guideButton.onclick=()=>navigate(false);
  accuracyButton.onclick=()=>navigate(true);
  window.addEventListener('hashchange',()=>show(window.location.hash==='#accuracy'));
  show(window.location.hash==='#accuracy');
}

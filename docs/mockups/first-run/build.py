# Rebuilds the install-sheet section of gate-and-install.html, then compare.html (now vs new).
import re
p='gate-and-install.html'; s=open(p).read()
css='''
  /* install sheet v2: pictures of where to tap */
  .sheet h2 { margin-bottom: 14px; }
  .st { display: flex; align-items: center; gap: 12px; margin-top: 10px; }
  .pic { flex: 1; min-width: 0; height: 62px; border-radius: 14px; background: #16181d; border: 1px solid #454c5c;
    display: flex; align-items: center; gap: 10px; padding: 0 12px; color: #fff; }
  .pic svg { width: 28px; height: 28px; flex: 0 0 auto; stroke: #dfe5ee; fill: none; stroke-width: 2.2; stroke-linecap: round; stroke-linejoin: round; }
  .pic.tb { justify-content: space-between; padding: 0 18px; }
  .pic .url { flex: 1; min-width: 0; height: 38px; border-radius: 19px; background: #2c2f36; color: #dfe5ee; font-size: 15px;
    display: flex; align-items: center; justify-content: center; }
  .pic .dots { font-size: 22px; letter-spacing: 2px; color: #dfe5ee; font-weight: 800; }
  .pic .row-t { flex: 1; font-size: 18px; font-weight: 600; color: #fff; white-space: nowrap; }
  .ring { display: flex; align-items: center; justify-content: center; padding: 5px; border-radius: 12px;
    outline: 3px solid #ffce3a; background: rgba(255, 206, 58, .16); }
  .pic.hit { outline: 3px solid #ffce3a; outline-offset: -1px; background: #2c2f36; }
  .ring svg, .hit svg { stroke: #fff; }
'''
s=re.sub(r'\n  /\* install sheet v2.*?(?=</style>)', '\n', s, flags=re.S)
s=s.replace('</style>', css+'</style>',1)
SH='<svg viewBox="0 0 32 32"><path d="M16 20V4M10 9l6-6 6 6M9 14H7v14h18V14h-2"/></svg>'
PL='<svg viewBox="0 0 32 32"><rect x="5" y="5" width="22" height="22" rx="5"/><path d="M16 11v10M11 16h10"/></svg>'
BK='<svg viewBox="0 0 32 32"><path d="M20 6l-10 10 10 10"/></svg>'
FW='<svg viewBox="0 0 32 32" style="opacity:.4"><path d="M12 6l10 10-10 10"/></svg>'
BO='<svg viewBox="0 0 32 32"><path d="M16 9c-3-2-7-2-11-1v17c4-1 8-1 11 1 3-2 7-2 11-1V8c-4-1-8-1-11 1zM16 9v17"/></svg>'
TB='<svg viewBox="0 0 32 32"><rect x="5" y="10" width="17" height="17" rx="4"/><path d="M11 6h12a4 4 0 0 1 4 4v12"/></svg>'
AH='<svg viewBox="0 0 32 32"><rect x="8" y="3" width="16" height="26" rx="3"/><path d="M16 11v8M12 15h8"/></svg>'
URL='<span class="url">mpowell95.github.io</span>'
def step(n,pic): return f'<div class="st"><div class="n">{n}</div>{pic}</div>'
safari1=f'<div class="pic tb">{BK}{FW}<span class="ring">{SH}</span>{BO}{TB}</div>'
chrome1=f'<div class="pic"><span class="ring">{SH}</span>{URL}<span class="dots">•••</span></div>'
andr1=f'<div class="pic">{URL}<span class="ring"><span class="dots" style="letter-spacing:0;line-height:1;writing-mode:vertical-rl">•••</span></span></div>'
def ios2(t): return f'<div class="pic hit"><span class="row-t">{t}</span>{PL}</div>'
def and2(t): return f'<div class="pic hit">{AH}<span class="row-t">{t}</span></div>'
def sheet(title,body,lt=False): return f'<div class="ph{" lt" if lt else ""}"><div class="sheet"><div class="x">×</div><h2>{title}</h2>{body}</div></div>'
T='Add to Home Screen'; TE='Añadir a inicio'
frames=[
 ('iPhone, Safari', sheet(T, step(1,safari1)+step(2,ios2(T)))),
 ('iPhone, Chrome', sheet(T, step(1,chrome1)+step(2,ios2(T)))),
 ('Android, Chrome', sheet(T, step(1,andr1)+step(2,and2('Add to Home screen')))),
 ('Android, Chrome, one tap', sheet(T, '<div class="btn wide">Add</div>')),
 ('Spanish', sheet(TE, step(1,chrome1)+step(2,ios2('Añadir a pantalla de inicio')))),
 ('Light', sheet(T, step(1,safari1)+step(2,ios2(T)), True)),
]
sec='<h1>Install sheet</h1>\n<div class="row">\n'+'\n'.join(f'  <figure><figcaption>{c}</figcaption>\n    {h}\n  </figure>' for c,h in frames)+'\n</div>\n\n'
s=re.sub(r'<h1>Install sheet</h1>.*?(?=<script>)', lambda m: sec, s, flags=re.S)
open(p,'w').write(s)

# compare.html
style=re.search(r'<style>(.*?)</style>',s,re.S).group(1)
tpl=re.search(r'<template id="bg">.*?</template>',s,re.S).group(0)
figs=dict(re.findall(r'<figure><figcaption>(.*?)</figcaption>\s*(<div class="ph.*?)\s*</figure>',s,re.S))
extra='''
  .ph { height: 874px; } .card { top: 300px; }
  .pair { display: flex; gap: 14px; margin: 0 0 34px; }
  .pair img { width: 402px; height: 874px; border-radius: 26px; border: 1px solid #2a3850; display: block; }
  .row { gap: 56px; }
'''
pairs=[('Name gate',[('Dark','now/gate-dark.png','Dark'),('Spanish','now/gate-es.png','Spanish_gate'),('Light','now/gate-light.png','Light_gate')]),
       ('Already have an account',[('Code box','now/gate-dark.png','"Already have an account?" tapped'),('Name made today','now/gate-isyou.png','Name made today'),('Older name','now/gate-taken.png','Older name'),('Waiting for Allow','now/gate-wait.png','Waiting for Allow')]),
       ('Install sheet',[('iPhone, Safari','now/sheet-safari.png','iPhone, Safari'),('iPhone, Chrome','now/sheet-dark.png','iPhone, Chrome'),
        ('Android, Chrome','now/sheet-android-menu.png','Android, Chrome'),('Android, Chrome, one tap','now/sheet-android.png','Android, Chrome, one tap'),
        ('Spanish','now/sheet-es.png','Spanish'),('Light','now/sheet-safari-light.png','Light')])]
# the gate's Spanish / Light frames share captions with the sheet's: take the first match for the gate
allf=re.findall(r'<figure><figcaption>(.*?)</figcaption>\s*(<div class="ph.*?)\s*</figure>',s,re.S)
first={}
for c,h in allf: first.setdefault(c,h)
figs['Spanish_gate']=first['Spanish']; figs['Light_gate']=first['Light']
out=['<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex, nofollow"><title>First run: now and new</title><style>'+style+extra+'</style></head><body>',tpl]
for h,items in pairs:
    out.append(f'<h1>{h}</h1><div class="row">')
    for cap,img,key in items:
        out.append(f'<div class="pair"><figure><figcaption>{cap}: now</figcaption><img src="{img}" alt=""></figure><figure><figcaption>New</figcaption>{figs[key]}</figure></div>')
    out.append('</div>')
out.append('''<script>
  const bg = document.getElementById('bg');
  document.querySelectorAll('.ph').forEach((p) => { p.prepend(bg.content.cloneNode(true)); const g = p.querySelector('.grid'); [...g.children].slice(0, 6).forEach((t) => g.append(t.cloneNode(true))); });
</script></body></html>''')
open('compare.html','w').write('\n'.join(out))

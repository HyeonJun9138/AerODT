"""Scientific figures from the frozen Seoul operation and dated design snapshot."""
from pathlib import Path
import csv,json,math
from collections import Counter
import numpy as np
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib.lines import Line2D

ROOT=Path(__file__).resolve().parents[3];OUT=ROOT/'data/workspace/documents/20261009_seoul_run_report';FIG=OUT/'figures'
def load(n):return json.loads((OUT/n).read_text(encoding='utf-8'))
def read(n):
    with (OUT/'tables'/n).open(encoding='utf-8-sig',newline='') as f:return list(csv.DictReader(f))
def v(r,k):return float(r[k]) if r.get(k) not in ('',None) else np.nan
S=load('summary.json');E=load('environment.json');F=read('flights.csv');P=read('facilities.csv');U=read('unfinished_flights.csv');TL=read('sample_timeline.csv')
NAVY='#173F65';TEAL='#008D88';RED='#D35745';GOLD='#C39625';BLUE='#4B97C2';GREY='#8294A3'
plt.rcParams.update({'font.family':'Malgun Gothic','font.size':11,'axes.spines.top':False,'axes.spines.right':False,'axes.unicode_minus':False,'axes.edgecolor':'#A9B6C0','grid.color':'#DCE4EB','grid.alpha':.65,'savefig.facecolor':'white','svg.fonttype':'path','figure.dpi':120})
CAP={}
def save(fig,name,caption):
    fig.savefig(FIG/(name+'.png'),dpi=210,bbox_inches='tight',pad_inches=.14)
    fig.savefig(FIG/(name+'.svg'),bbox_inches='tight',pad_inches=.14);plt.close(fig);CAP[name]=caption
def grid(ax):ax.grid(axis='y');ax.set_axisbelow(True)
def labels(ax,full=False):
    offsets={'VP001':(-32,8),'VP002':(3,-18),'VP004':(-26,8),'VP005':(-35,-18),'VP007':(-32,5),'VP008':(5,-18),'VP009':(-15,9),'VP011':(5,5),'VP012':(-18,9),'VP013':(-12,-18),'VP014':(-38,-14),'VP017':(3,-18),'VP018':(4,8)}
    for p in E['ports']:
        if not full and p['id']=='VP018':continue
        ax.scatter(p['longitude'],p['latitude'],s=28,c=NAVY,edgecolor='white',zorder=5)
        text=p['id'][2:]+(' '+p['name'] if not full else '')
        ax.annotate(text,(p['longitude'],p['latitude']),xytext=offsets.get(p['id'],(4,7)),textcoords='offset points',fontsize=8,ha='left',zorder=6)
def mapaxes(ax,full=False):
    ax.set_aspect(1/math.cos(math.radians(37.54)));ax.set_xlabel('경도 °E');ax.set_ylabel('위도 °N');ax.grid(alpha=.25)
    ax.set_xlim((126.44,127.15) if full else (126.765,127.145));ax.set_ylim((37.43,37.66) if full else (37.448,37.655))

def main():
    for p in E['ports']:
        CAP[p['id'].lower()]=f"{p['id']} {p['name']}의 실제 Cesium 3D 시설 모델과 지상 배치도. 2026년 10월 7일 설계 스냅샷이며 현재 시설 정의와 일치한다."
    net=E['network'];nodes={p['id']:p for p in net['nodes']+net['fatos']}
    fig,axes=plt.subplots(2,1,figsize=(10,8),gridspec_kw={'height_ratios':[1,2.1]},layout='constrained')
    for ax,full in zip(axes,[True,False]):
        for link in net['links']:
            a,b=nodes.get(link['from']),nodes.get(link['to'])
            if a and b:ax.plot([a['longitude'],b['longitude']],[a['latitude'],b['latitude']],lw=.7,c={'F':BLUE,'C':GOLD,'G':TEAL}.get(link.get('segment'),GREY),alpha=.6)
        labels(ax,full);mapaxes(ax,full)
    axes[0].set_title('수도권 전체와 인천 연결');axes[1].set_title('서울 시설과 경유점 연결 상세')
    save(fig,'network','설계 스냅샷의 18개 시설 134개 경유점 56개 FATO 종점 266개 연결을 좌표에서 추출했다. 위는 인천을 포함한 전체, 아래는 서울 상세다. 지형·건물은 표시하지 않았다.')
    R=load('routes_observed.json');fig,axes=plt.subplots(2,1,figsize=(10,8),gridspec_kw={'height_ratios':[1,2.1]},layout='constrained')
    for ax,full in zip(axes,[True,False]):
        for pts in R.values():
            a=np.array([[r[2],r[1]] for r in pts if r[4] in ('climb','cruise','descent','hold','landing')])
            if len(a):ax.plot(a[:,0],a[:,1],color=BLUE,lw=.45,alpha=.12)
        labels(ax,full);mapaxes(ax,full)
    axes[0].set_title('출발 1,786편의 관측 비행 경로');axes[1].set_title('서울 도심 구간 상세')
    save(fig,'observed_routes','264만 위치 기록에서 편별 20초 이상 간격의 공중 단계 표본을 추출했다. 선은 관측점을 연결한 것이며, 공간상의 겹침이 곧 같은 시각의 근접을 뜻하지 않는다.')
    fig,axes=plt.subplots(1,2,figsize=(10,4),layout='constrained')
    labs=['GATE 완료','접지 후 대기','공중 미완료','미출발'];vals=[1768,5,13,178]
    axes[0].barh(labs[::-1],vals[::-1],color=[NAVY,GOLD,RED,GREY][::-1]);axes[0].set_xlim(0,2050);axes[0].set_xlabel('편수');axes[0].set_title('전체 계획 1,964편')
    for i,n in enumerate(vals[::-1]):axes[0].text(n+18,i,f'{n:,}',va='center')
    x=[1767,1768,1768];axes[1].bar(['계획 종료','24시','관측 종료'],np.array(x)/1964*100,color=[GREY,BLUE,TEAL]);axes[1].set_ylim(0,105);axes[1].set_ylabel('GATE 완료율 %')
    for i,n in enumerate(x):axes[1].text(i,n/1964*100+1,f'{n:,}편\n{n/1964*100:.2f}%',ha='center')
    save(fig,'outcomes','GATE 도착 in_block을 완료 기준으로 사용했다. 계획 종료 1,767편에서 최종 1,768편으로 1편만 추가됐으며 196편이 남았다.')
    fig,axes=plt.subplots(2,1,figsize=(10,6),layout='constrained')
    for name,key,col in [('계획 출발','planned_departure_s',GREY),('실제 출발','actual_departure_s',BLUE),('접지','actual_arrival_s',GOLD),('GATE 완료','actual_in_block_s',NAVY)]:
        ts=sorted(v(r,key)/3600 for r in F if r[key]!='');axes[0].step([6.5]+ts+[S['end_s']/3600],[0]+list(range(1,len(ts)+1))+[len(ts)],where='post',label=name,c=col)
    for ax in axes:ax.axvline(S['planned_close_s']/3600,c=RED,ls='--');ax.set_xlim(6.5,S['end_s']/3600);grid(ax)
    axes[0].legend(ncol=4,fontsize=9);axes[0].set_ylabel('누적 편수');axes[0].set_title('22시 08분 이후 추가 GATE 완료 없음')
    for key,label,col in [('air_phase_count','공중 단계 합계',BLUE),('hold_phase_count','hold 단계',RED),('gate_in_count','접지 후 GATE 단계',GOLD)]:axes[1].plot([v(r,'time_s')/3600 for r in TL],[v(r,key) for r in TL],label=label,c=col,lw=1)
    axes[1].set_xlabel('누적 시뮬레이션 시각 시');axes[1].set_ylabel('기체 수');axes[1].legend(ncol=3,fontsize=9)
    save(fig,'progress','위는 사건 시각의 누적 편수, 아래는 약 30초 간격의 기체 단계 수다. 점선은 계획 종료 22:06:14다. 마지막 GATE 완료 뒤 22시간 08분 동안 완료 수가 늘지 않았다.')
    H=read('hourly_movements.csv');fig,ax=plt.subplots(figsize=(10,4),layout='constrained')
    for off,key,label,col in [(-.28,'planned','계획 출발',GREY),(0,'off_block','실제 출발',BLUE),(.28,'in_block','GATE 완료',TEAL)]:ax.bar([v(r,'hour')+off for r in H if v(r,'hour')<=23],[v(r,key) for r in H if v(r,'hour')<=23],width=.27,label=label,color=col)
    ax.set_xlabel('누적 시뮬레이션 시각 시');ax.set_ylabel('구간 내 편수');ax.set_xticks(range(6,24,2));ax.legend(ncol=3);grid(ax)
    save(fig,'hourly','정시 기준 1시간 구간별 처리량이다. 06시 구간은 06:30부터 30분만 포함한다. 계획 종료 후 출발 3편과 GATE 완료 1편이 추가됐다.')
    OD=read('od.csv');ids=[r['id'] for r in P];fig,axes=plt.subplots(1,2,figsize=(12,6),layout='constrained')
    for ax,key,title in [(axes[0],'planned','계획 OD 편수'),(axes[1],'unfinished','미완료 OD 편수')]:
        m=np.zeros((18,18),int)
        for r in OD:m[ids.index(r['origin']),ids.index(r['destination'])]=int(r[key])
        im=ax.imshow(m,cmap='Blues' if key=='planned' else 'OrRd');fig.colorbar(im,ax=ax,shrink=.62,label='편수')
        ax.set_xticks(range(18),[x[2:] for x in ids],rotation=90,fontsize=8);ax.set_yticks(range(18),[x[2:] for x in ids],fontsize=8);ax.set_xlabel('도착 시설 번호');ax.set_ylabel('출발 시설 번호');ax.set_title(title)
    save(fig,'od','계획 1,964편과 최종 미완료 196편의 같은 OD 행렬이다. 시설 번호 001~018은 좌표 표와 일치하며, 각 셀의 원값은 od.csv에 수록했다.')
    fig,axes=plt.subplots(1,2,figsize=(10,4.2),layout='constrained')
    for key,label,col in [('off_delay_s','출발',BLUE),('touch_delay_s','접지',TEAL),('in_block_delay_s','GATE',NAVY)]:
        a=np.sort([max(0,v(r,key))/60 for r in F if r[key]!='']);axes[0].plot(a,np.arange(1,len(a)+1)/len(a)*100,label=f'{label} n={len(a):,}',c=col)
    axes[0].set_xscale('symlog',linthresh=5);axes[0].set_xlabel('지연 분 5분 초과 로그 눈금');axes[0].set_ylabel('누적 비율 %');axes[0].legend(fontsize=9);axes[0].axvline(5,c=RED,ls='--');grid(axes[0])
    a=[v(r,'touch_delay_s') for r in F if r['touch_delay_s']!=''];breaks=[-math.inf,0,300,900,1800,math.inf];bins=[sum(lo<x<=hi for x in a) for lo,hi in zip(breaks,breaks[1:])]
    axes[1].bar(['조기 또는\n정시','0~5분','5~15분','15~30분','30분 초과'],bins,color=[TEAL,BLUE,GOLD,RED,NAVY]);axes[1].set_ylabel('편수');axes[1].set_title('접지 지연 산출 가능 1,772편');grid(axes[1])
    for i,n in enumerate(bins):axes[1].text(i,n+5,str(n),ha='center')
    save(fig,'delay','양의 지연 max(0, 실제−계획)을 표시했다. 접지 1,773편 중 계획 도착 시각이 없는 1편은 접지 지연 통계에서 제외했다. 미완료편의 미래 도착은 추정하지 않았다.')
    names=[r['id'][2:]+' '+r['name'] for r in P];yy=np.arange(18);fig,axes=plt.subplots(1,2,figsize=(10.5,7),layout='constrained')
    axes[0].barh(yy,[v(r,'planned_arrivals') for r in P],color='#E0E6EB',label='계획 도착');axes[0].barh(yy,[v(r,'gate_completed') for r in P],color=TEAL,label='GATE 완료');axes[0].legend(fontsize=9);axes[0].set_xlabel('편수')
    axes[1].barh(yy,[v(r,'arrival_p95_s')/60 for r in P],color=BLUE);axes[1].set_xlabel('접지 지연 p95 분');axes[1].set_title('접지 지연을 계산할 수 있는 편')
    for ax in axes:ax.set_yticks(yy,names,fontsize=9);ax.invert_yaxis()
    save(fig,'facility_results','시설별 계획 도착과 GATE 완료, 접지 지연의 95백분위를 비교했다. 미완료편은 지연 분포에 포함되지 않으므로 완료율과 함께 평가한다.')
    fig,ax=plt.subplots(figsize=(10,6),layout='constrained');ordered=sorted(U,key=lambda r:v(r,'actual_departure_s'))
    for i,r in enumerate(ordered):
        a=v(r,'actual_departure_s')/3600;b=v(r,'actual_arrival_s')/3600
        if np.isnan(b):ax.barh(i,S['end_s']/3600-a,left=a,color=RED,height=.62)
        else:ax.barh(i,b-a,left=a,color=BLUE,height=.62);ax.barh(i,S['end_s']/3600-b,left=b,color=GOLD,height=.62)
    ax.set_yticks(range(18),[r['aircraft_id']+' / '+r['destination'] for r in ordered],fontsize=9);ax.invert_yaxis();ax.set_xlabel('누적 시뮬레이션 시각 시');ax.set_xlim(16,44.5);ax.axvline(S['planned_close_s']/3600,c=GREY,ls='--')
    ax.legend(handles=[Line2D([0],[0],c=RED,lw=8,label='미접지 편의 출발 이후 경과'),Line2D([0],[0],c=BLUE,lw=8,label='접지 전'),Line2D([0],[0],c=GOLD,lw=8,label='접지 후 GATE 미완료')],fontsize=9,loc='lower center',bbox_to_anchor=(.5,1.01),ncol=3)
    save(fig,'unfinished_timeline','18편의 관측 경과다. 빨간 구간은 출발 이후 전체 경과이며 순수 체공 대기시간과 다르다. 끝점은 실제 완료가 아닌 관측 종료를 뜻한다.')
    fig,axes=plt.subplots(2,1,figsize=(10,5.7),layout='constrained');x=np.arange(18)
    axes[0].bar(x,[v(r,'gates') for r in P],color='#E2E8EE',label='설정 GATE');axes[0].bar(x,[v(r,'standing') for r in P],color=[RED if r['id'] in ('VP001','VP005','VP007','VP013') else TEAL for r in P],label='사건으로 재구성한 점유');axes[0].set_ylabel('GATE 수');axes[0].legend(ncol=2,fontsize=9)
    axes[1].bar(x,[v(r,'ground_unfinished') for r in P],color=GOLD,label='접지 후 대기');axes[1].bar(x,[v(r,'airborne_unfinished') for r in P],bottom=[v(r,'ground_unfinished') for r in P],color=RED,label='공중 미완료');axes[1].set_ylabel('편수');axes[1].legend(ncol=2,fontsize=9)
    for ax in axes:ax.set_xticks(x,[r['id'][2:] for r in P]);ax.set_xlabel('시설 번호');grid(ax)
    save(fig,'gate_occupancy','마지막 in_block 이후 off_block이 없는 기체 89대로 최종 GATE 점유를 재구성했다. 가산 014는 GATE 점유 0/6인데 공중에 2편이 남아 포화 시설과 다른 정체 양상을 보인다.')
    fig,axes=plt.subplots(1,2,figsize=(10,4.4),layout='constrained');heads={}
    for r in sorted(read('unstarted_flights.csv'),key=lambda r:v(r,'planned_departure_s')):heads.setdefault(r['aircraft_id'],r)
    counts=Counter(r['last_psu_reason'] for r in heads.values());short=['이륙 경로 또는\n패드 점유','접근 대기점\n여유 대기','PSU 결정\n기록 없음'];values=[28,11,10]
    axes[0].bar(short,values,color=[RED,GOLD,GREY]);axes[0].set_ylabel('기체 수');axes[0].set_title('49대의 첫 미출발편');grid(axes[0])
    for i,n in enumerate(values):axes[0].text(i,n+.5,str(n),ha='center')
    a=read('aircraft.csv');z=sorted([r for r in a if v(r,'unstarted')>0],key=lambda r:v(r,'unstarted'),reverse=True)[:12]
    axes[1].barh([r['aircraft'] for r in z][::-1],[v(r,'unstarted') for r in z][::-1],color=BLUE);axes[1].set_xlabel('미출발 계획 편수');axes[1].set_title('잔여 계획이 많은 12대')
    save(fig,'unstarted','미출발 178편은 49대에 분포한다. 기체별 첫 미출발편의 마지막 PSU 결정에서 28대는 이륙 경로·패드 점유, 11대는 도착 접근 대기점 여유를 기다렸다. 기록 없음 10대는 원인을 임의 대입하지 않았다.')
    M=read('minimum_pair_trace.csv');fig,axes=plt.subplots(1,2,figsize=(10,4),layout='constrained')
    for k,label,col in [('distance_3d_m','3차원 거리',NAVY),('horizontal_m','수평 거리',BLUE),('vertical_m','고도 차',GOLD)]:axes[0].plot([v(r,'relative_s') for r in M],[v(r,k) for r in M],label=label,c=col)
    axes[0].set_xlabel('원 정밀 최소거리 시각에 대한 상대 초');axes[0].set_ylabel('거리 m');axes[0].legend(fontsize=9);grid(axes[0])
    traces=read('critical_tracks.csv');mm=S['source_minimum_pair']['minimum_3d'];lat,lon=mm['positions'][0][:2]
    for aid,col in [('UAM0010',BLUE),('UAM0049',RED)]:
        rr=[r for r in traces if r['aircraft_id']==aid and abs(v(r,'t')-mm['time_s'])<=25]
        xx=[(v(r,'lon')-lon)*111195*math.cos(math.radians(lat)) for r in rr];yy=[(v(r,'lat')-lat)*111195 for r in rr]
        axes[1].plot(xx,yy,c=col,label=aid,lw=2)
        if rr:axes[1].scatter(xx[0],yy[0],marker='o',c=col,s=16)
    axes[1].set_aspect('equal');axes[1].set_xlabel('동쪽 상대 거리 m');axes[1].set_ylabel('북쪽 상대 거리 m');axes[1].legend(fontsize=9);axes[1].grid(alpha=.3)
    save(fig,'minimum_case','17:40:11.262의 UAM0010 순항과 UAM0049 대기 근접이다. 원 정밀 기록의 3차원 최소는 1.655981m, 반올림 궤적 재계산은 1.675734m다. 점 사이 연속 최소나 기체 외형 충돌은 검증하지 않았다.')
    phase=read('screen_phase_counts.csv');hour=read('screen_hourly.csv');fig,axes=plt.subplots(1,2,figsize=(10,4),layout='constrained')
    axes[0].barh([r['phase_pair'] for r in phase[:7]][::-1],[v(r,'samples') for r in phase[:7]][::-1],color=BLUE);axes[0].set_xlabel('동시 미달 쌍 표본 수');axes[0].set_title('빈도가 큰 단계 조합')
    axes[1].bar([v(r,'hour') for r in hour],[v(r,'samples') for r in hour],color=RED);axes[1].set_xlabel('누적 시뮬레이션 시각 시');axes[1].set_ylabel('쌍 표본 수');grid(axes[1])
    save(fig,'proximity_screen','두 기체가 모두 명시한 공중 단계일 때 수평 120m 미만과 수직 45m 미만을 동시에 만족한 9,552개 쌍 표본이다. 835개 기체 쌍이 포함되며 사고 횟수·독립 사건 수·지속시간과 다르다.')
    fig,axes=plt.subplots(1,2,figsize=(10,4.1),layout='constrained')
    labs=['저잔량','임계잔량','고갈'];vals=[S['battery_warning_flights'][k] for k in ('battery_low','battery_critical','battery_depleted')]
    axes[0].bar(labs,vals,color=[GOLD,RED,NAVY]);axes[0].set_ylabel('경고를 기록한 운항 편수');axes[0].set_ylim(0,1400);grid(axes[0])
    for i,n in enumerate(vals):axes[0].text(i,n+12,f'{n:,}',ha='center')
    for cat,col in [('GATE 완료',TEAL),('공중 미완료',RED),('접지 후 대기',GOLD)]:
        rr=[r for r in F if r['outcome']==cat and r['energy_used_kwh']!=''];axes[1].scatter([v(r,'hold_s')/60 for r in rr],[v(r,'energy_used_kwh') for r in rr],label=cat,c=col,s=17,alpha=.5)
    axes[1].set_xscale('symlog',linthresh=1);axes[1].set_yscale('log');axes[1].set_xlabel('누적 체공 대기 분 1분 초과 로그');axes[1].set_ylabel('편별 추정 사용 에너지 kWh 로그');axes[1].legend(fontsize=9)
    save(fig,'energy','대표 추정 에너지 모델의 record_only 정책이다. 고갈 경고는 718편에 기록됐다. 경고가 있어도 운항이 계속되므로 실제 배터리로 비행 가능한 시간이나 수송 실적으로 해석하지 않는다.')
    (OUT/'figure_captions.json').write_text(json.dumps(CAP,ensure_ascii=False,indent=2),encoding='utf-8')
    print('FIGURES',len(CAP),flush=True)

if __name__=='__main__':main()

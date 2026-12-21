"""Publication figures for the frozen Ulsan run; all metrics from saved logs."""
from pathlib import Path
import json,csv,math,zipfile,hashlib
from collections import Counter
import numpy as np
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib.ticker import FuncFormatter

ROOT=Path(__file__).resolve().parents[2];OUT=ROOT/'data/workspace/documents/20261008_ulsan_run_report';FIG=OUT/'figures';FIG.mkdir(exist_ok=True)
S=json.loads((OUT/'summary.json').read_text(encoding='utf-8'));ENV=json.loads((OUT/'environment.json').read_text(encoding='utf-8'))
def read(n):
    with (OUT/'tables'/n).open(encoding='utf-8-sig',newline='') as f:return list(csv.DictReader(f))
def val(r,k):return float(r[k]) if r.get(k) not in ('',None) else np.nan
F=read('flights.csv');P=read('facilities.csv');OD=read('od.csv');TL=read('sample_timeline.csv');U=read('unfinished_flights.csv')
NAVY='#163E65';TEAL='#008D88';RED='#D45A49';GOLD='#C89525';BLUE='#4695BF';GREY='#8395A5'
plt.rcParams.update({'font.family':'Malgun Gothic','font.size':11,'axes.spines.top':False,'axes.spines.right':False,'axes.unicode_minus':False,'axes.edgecolor':'#A9B6C0','grid.color':'#DCE4EB','grid.alpha':.7,'savefig.facecolor':'white','svg.fonttype':'path','figure.dpi':120})
CAP={}
def save(fig,name,cap):
    fig.savefig(FIG/(name+'.png'),dpi=210,bbox_inches='tight',pad_inches=.12)
    fig.savefig(FIG/(name+'.svg'),bbox_inches='tight',pad_inches=.12);plt.close(fig);CAP[name]=cap
def grid(ax):ax.grid(axis='y');ax.set_axisbelow(True)
def timeaxis(ax):ax.set_xlabel('누적 시뮬레이션 시각 시');ax.set_xlim(S['start_s']/3600,S['end_s']/3600)
def mapaxes(ax):
    ax.set_aspect(1/math.cos(math.radians(35.55)));ax.set_xlabel('경도 °E');ax.set_ylabel('위도 °N');ax.grid(alpha=.3)
def facilities(ax,labels=True):
    for p in ENV['ports']:
        ax.scatter(p['longitude'],p['latitude'],s=45,c=NAVY,edgecolor='white',zorder=5)
        if labels:ax.annotate(p['id'].replace('VP','')+' '+p['name'].split(',')[0],(p['longitude'],p['latitude']),xytext=(5,5),textcoords='offset points',fontsize=9)

def main():
    # The retained source has the same ten facility geometry definitions.
    archive=ROOT/'data/workspace/design_report_review/reports/design/644382b2508b42f68d1f9efb5fbe02a2/figures_and_data.zip'
    sources=[]
    with zipfile.ZipFile(archive) as z:
        snap=json.loads(z.read('data/snapshot.json'));(OUT/'inputs/design_figure_snapshot.json').write_text(json.dumps(snap,ensure_ascii=False),encoding='utf-8')
        for n,p in enumerate(ENV['ports'],19):
            for suffix in ('','_3d','_layout'):
                member=f'figures/figure_{n:03}{suffix}.png';data=z.read(member);dest=FIG/(p['id'].lower()+suffix+'.png');dest.write_bytes(data)
                sources.append({'facility':p['id'],'archive':str(archive),'member':member,'file':dest.name,'sha256':hashlib.sha256(data).hexdigest()})
            svg=f'figures/figure_{n:03}_layout.svg';(FIG/(p['id'].lower()+'_layout.svg')).write_bytes(z.read(svg))
            CAP[p['id'].lower()]=p['name']+'의 실제 Cesium 시설 모델과 저장 배치도. 같은 시설 정의의 기존 렌더를 재사용했으며 흰 배경 3D 형상과 FATO·GATE 배치를 나란히 제시했다.'
    (OUT/'inputs/facility_figure_sources.json').write_text(json.dumps(sources,ensure_ascii=False,indent=2),encoding='utf-8')
    prior=json.loads((OUT/'inputs/saved_operating_snapshot.json').read_text())['metadata'];net=prior['network'];allnodes={p['id']:p for p in net['nodes']+net.get('fatos',[])}
    fig,ax=plt.subplots(figsize=(10,7),layout='constrained')
    counts=Counter((r['origin'],r['destination']) for r in F)
    for link in net['links']:
        a,b=allnodes.get(link['from']),allnodes.get(link['to'])
        if a and b and a['latitude']<36 and b['latitude']<36:ax.plot([a['longitude'],b['longitude']],[a['latitude'],b['latitude']],lw=.65,c={'F':BLUE,'C':GOLD,'G':TEAL}.get(link['segment'],GREY),alpha=.6)
    facilities(ax);mapaxes(ax);ax.set_title('울산 10개 버티포트와 저장 항로망')
    save(fig,'network','계획 항로의 좌표를 추출한 도면. 바탕 지도·지형을 사용하지 않은 WGS84 평면 표시이며 운항 궤적과 구분한다. 시설 번호는 좌표 부록과 연결된다.')
    R=json.loads((OUT/'routes_observed.json').read_text())
    fig,ax=plt.subplots(figsize=(10,7),layout='constrained')
    for f,rows in R.items():
        pts=[r for r in rows if r[4] in ('climb','cruise','descent','hold','landing')]
        if pts:ax.plot([r[2] for r in pts],[r[1] for r in pts],c=BLUE,lw=.4,alpha=.10)
    facilities(ax);mapaxes(ax);ax.set_title('출발한 1,044편의 관측 비행 궤적')
    save(fig,'observed_routes','원시 위치 기록에서 20초 이상 간격으로 추출한 공중 단계 궤적. 모든 편의 실제 기록을 사용했으며, 구간 사이 선은 시각적 연결이다. 원본 궤적 전체는 자료 묶음에 보존했다.')
    fig,axes=plt.subplots(1,2,figsize=(10,4.3),layout='constrained')
    labels=['GATE 완료','접지 후 대기','공중 미완료','미출발'];values=[1030,6,8,97]
    axes[0].barh(labels[::-1],values[::-1],color=[NAVY,GOLD,RED,GREY][::-1]);axes[0].set_xlabel('편수');axes[0].set_title('1,141편의 관측 종료 상태')
    for y,v in enumerate(values[::-1]):axes[0].text(v+8,y,f'{v:,}',va='center')
    axes[0].set_xlim(0,1170)
    xs=[S['checkpoints'][i]['gate_completed'] for i in (0,1,3)]
    axes[1].bar(['계획 종료','24시','관측 종료'],np.array(xs)/1141*100,color=[GREY,BLUE,TEAL]);axes[1].set_ylim(0,100);axes[1].set_ylabel('GATE 완료율 %');axes[1].set_title('공통 분모 1,141편')
    for i,v in enumerate(xs):axes[1].text(i,v/1141*100+1,f'{v:,}편\n{v/1141*100:.1f}%',ha='center',fontsize=10)
    save(fig,'outcomes','완료는 in_block 사건으로 판정했다. 접지 1,036편 중 6편은 GATE에 도달하지 않았다. 예정 시각이 지난 미출발 97편도 전체 계획 분모에 유지했다.')
    fig,axes=plt.subplots(2,1,figsize=(10,6.1),layout='constrained')
    for name,key,col in [('계획 출발','planned_departure_s',GREY),('실제 출발','actual_departure_s',BLUE),('접지','actual_arrival_s',GOLD),('GATE 완료','actual_in_block_s',NAVY)]:
        times=sorted(val(r,key)/3600 for r in F if r[key]!='');axes[0].step([S['start_s']/3600]+times+[S['end_s']/3600],[0]+list(range(1,len(times)+1))+[len(times)],where='post',label=name,c=col)
    for ax in axes:ax.axvline(S['planned_close_s']/3600,c=RED,ls='--',label='계획 종료');timeaxis(ax);grid(ax)
    axes[0].legend(ncol=5,fontsize=9);axes[0].set_ylabel('누적 편수');axes[0].set_title('마지막 완료 뒤 약 38시간의 정체')
    times=[val(r,'time_s')/3600 for r in TL]
    for key,label,col in [('hold_phase_count','hold 단계',RED),('gate_in_count','접지 후 GATE 단계',GOLD),('air_phase_count','공중 단계 합계',BLUE)]:axes[1].plot(times,[val(r,key) for r in TL],label=label,c=col,lw=1.1)
    axes[1].set_ylabel('기체 수');axes[1].legend(ncol=3,fontsize=9)
    save(fig,'progress','위는 개별 사건 시각의 누적 실적이고 아래는 약 30초 간격 궤적 단계 집계다. 24시 이후에도 같은 운용일의 누적 시계를 유지한다. 26:54:07 이후 GATE 완료가 증가하지 않았다.')
    H=read('hourly_movements.csv');fig,ax=plt.subplots(figsize=(10,4.2),layout='constrained')
    for off,key,label,col in [(-.28,'planned','계획 출발',GREY),(0,'off_block','실제 출발',BLUE),(.28,'in_block','GATE 완료',TEAL)]:ax.bar([val(r,'hour')+off for r in H if val(r,'hour')<31],[val(r,key) for r in H if val(r,'hour')<31],width=.27,label=label,color=col)
    ax.set_xlabel('누적 시뮬레이션 시각 시');ax.set_ylabel('해당 1시간 구간의 편수');ax.set_title('운용시간 안팎의 처리 실적');ax.legend(ncol=3);grid(ax)
    save(fig,'hourly','시계 정시 기준 구간별 사건 수. 첫 구간은 06:30부터이므로 30분이며, 전체 관측 마지막 구간도 부분 구간이다. 비어 있는 후반 시각은 누적 진행 그림에서 확인한다.')
    ids=[p['id'] for p in P];names=[p['id'].replace('VP','')+' '+p['name'].split(',')[0] for p in P]
    fig,axes=plt.subplots(1,2,figsize=(10.5,5.8),layout='constrained')
    for ax,metric,title in [(axes[0],'planned','계획 OD 편수'),(axes[1],'unfinished','관측 종료 미완료 편수')]:
        m=np.zeros((10,10),int)
        for r in OD:m[ids.index(r['origin']),ids.index(r['destination'])]=int(r[metric])
        im=ax.imshow(m,cmap='Blues' if metric=='planned' else 'OrRd');ax.set_xticks(range(10),[x.replace('VP','') for x in ids]);ax.set_yticks(range(10),names,fontsize=9);ax.set_xlabel('도착 시설 번호');ax.set_title(title)
        for i in range(10):
            for j in range(10):
                if m[i,j]:ax.text(j,i,m[i,j],ha='center',va='center',fontsize=8,c='white' if m[i,j]>m.max()*.55 else NAVY)
    save(fig,'od','왼쪽은 1,141편의 계획 OD, 오른쪽은 GATE 미완료 111편의 같은 OD 집계다. 미출발·공중 대기·접지 후 대기를 모두 포함하며 수요가 발생하지 않은 셀은 비워 두었다.')
    fig,axes=plt.subplots(1,2,figsize=(10,5),layout='constrained');yy=np.arange(10)
    axes[0].barh(yy,[val(r,'planned_arrivals') for r in P],color='#E0E6EB',label='계획 도착');axes[0].barh(yy,[val(r,'gate_completed') for r in P],color=TEAL,label='GATE 완료');axes[0].set_yticks(yy,names);axes[0].invert_yaxis();axes[0].legend();axes[0].set_xlabel('편수')
    axes[1].barh(yy,[val(r,'arrival_p95_s')/60 for r in P],color=BLUE);axes[1].set_yticks(yy,names);axes[1].invert_yaxis();axes[1].set_xlabel('접지 지연 p95 분');axes[1].set_title('접지한 편에 한정한 지연 분포')
    save(fig,'facility_results','시설별 완료 수와 접지 지연의 95백분위. 지연은 접지한 편의 조건부 통계이므로, 미접지·미출발을 포함한 전체 계획 완료율과 함께 읽는다.')
    fig,axes=plt.subplots(1,2,figsize=(10,4.2),layout='constrained')
    for key,label,col in [('off_delay_s','출발',BLUE),('touch_delay_s','접지',TEAL),('in_block_delay_s','GATE 완료',NAVY)]:
        v=np.sort([max(0,val(r,key))/60 for r in F if r[key]!='']);axes[0].plot(v,np.arange(1,len(v)+1)/len(v)*100,c=col,label=f'{label} n={len(v)}')
    axes[0].set_xscale('symlog',linthresh=5);axes[0].set_xlabel('지연 분 5분 초과 로그 눈금');axes[0].set_ylabel('누적 비율 %');axes[0].legend(fontsize=9);axes[0].axvline(5,c=RED,ls='--');grid(axes[0])
    breaks=[-math.inf,0,300,900,1800,math.inf];labels=['조기 또는\n정시','0~5분','5~15분','15~30분','30분 초과'];v=[val(r,'touch_delay_s') for r in F if r['touch_delay_s']!=''];counts=[sum(a<x<=b for x in v) for a,b in zip(breaks,breaks[1:])]
    axes[1].bar(labels,counts,color=[TEAL,BLUE,GOLD,RED,NAVY]);axes[1].set_ylabel('접지 편수');axes[1].set_title('접지 1,036편의 지연 구간');grid(axes[1])
    for i,n in enumerate(counts):axes[1].text(i,n+5,n,ha='center')
    save(fig,'delay','양의 지연 max(0, 실제 시각−계획 시각)을 사용했다. 누적 분포는 해당 사건이 발생한 편에 한정한다. 미완료편의 미래 완료 시각은 추정하지 않았다.')
    fig,ax=plt.subplots(figsize=(10,4.3),layout='constrained')
    for n,r in enumerate(sorted(U,key=lambda r:val(r,'actual_departure_s'))):
        a=val(r,'actual_departure_s')/3600;b=val(r,'actual_arrival_s')/3600
        if np.isnan(b):ax.barh(n,S['end_s']/3600-a,left=a,color=RED,height=.62)
        else:ax.barh(n,b-a,left=a,color=BLUE,height=.62);ax.barh(n,S['end_s']/3600-b,left=b,color=GOLD,height=.62)
    ax.set_yticks(range(14),[r['aircraft_id']+' / '+r['destination'] for r in sorted(U,key=lambda r:val(r,'actual_departure_s'))],fontsize=9);ax.invert_yaxis();timeaxis(ax);ax.set_title('미완료 14편의 관측 경과');ax.axvline(S['planned_close_s']/3600,c=GREY,ls='--')
    save(fig,'unfinished_timeline','빨강은 출발부터 관측 종료까지 접지하지 않은 편, 파랑은 접지 전, 황색은 접지 후 GATE 미완료 구간이다. 빨간 전체 길이는 순수 체공 대기시간이 아니며 출발 이후 경과다.')
    fig,axes=plt.subplots(1,2,figsize=(10,4.2),layout='constrained')
    stands=[val(r,'standing') for r in P];axes[0].bar(range(10),stands,color=[RED if r['id'] in ['VP022','VP024','VP025'] else TEAL for r in P]);axes[0].axhline(8,c=GREY,ls='--');axes[0].set_xticks(range(10),[r['id'].replace('VP','') for r in P]);axes[0].set_ylim(0,9);axes[0].set_ylabel('점유 GATE 개수');axes[0].set_title('각 시설 GATE 8개')
    axes[1].bar(range(10),[val(r,'ground_unfinished') for r in P],label='접지 후 대기',color=GOLD);axes[1].bar(range(10),[val(r,'airborne_unfinished') for r in P],bottom=[val(r,'ground_unfinished') for r in P],label='공중 미완료',color=RED);axes[1].set_xticks(range(10),[r['id'].replace('VP','') for r in P]);axes[1].set_ylabel('편수');axes[1].legend();axes[1].set_title('목적지별 남은 14편')
    save(fig,'gate_occupancy','관측 종료 API의 시설 점유와 원시 사건의 미완료 상태를 연결했다. 022·024·025의 GATE는 각각 8/8 점유이고 접지 후 2편씩, 공중에는 3·3·2편이 남았다. 다른 시설의 여유를 즉시 사용 가능하다는 뜻은 아니다.')
    fig,ax=plt.subplots(figsize=(10,6.5),layout='constrained');facilities(ax,False)
    for p in ENV['ports']:ax.annotate(p['id']+' '+p['name'].split(',')[0],(p['longitude'],p['latitude']),xytext=(5,6),textcoords='offset points',fontsize=9)
    snap=json.loads((OUT/'inputs/pilot_status.json').read_text())['aircraft']
    for a in snap:
        ax.scatter(a['longitude_deg'],a['latitude_deg'],s=25,c=RED if a['airborne'] else GOLD,marker='^' if a['airborne'] else 's',zorder=7)
    mapaxes(ax);ax.set_title('관측 종료 미완료 기체 위치');save(fig,'final_positions','일시정지된 시각의 관측 위치. 빨강 삼각형은 공중 8대, 황색 사각형은 접지 후 6대다. 모든 기체가 울산역·우정혁신도시·효문역/울산공항 세 목적지 주변에 모여 있다.')
    fig,axes=plt.subplots(1,2,figsize=(10,4.5),layout='constrained')
    vals=[val(r,'hold_s')/60 for r in F if r['actual_departure_s']!=''];done=[val(r,'hold_s')/60 for r in F if r['gate_completed']=='True']
    for v,label,col in [(done,'GATE 완료 1,030편',TEAL),(vals,'출발 1,044편',RED)]:
        v=np.sort(v);axes[0].plot(v,np.arange(1,len(v)+1)/len(v)*100,label=label,c=col)
    axes[0].set_xscale('symlog',linthresh=1);axes[0].set_xlabel('기록된 체공 대기 분');axes[0].set_ylabel('누적 비율 %');axes[0].legend(fontsize=9)
    hu=[r for r in U if r['phase']=='hold'];axes[1].barh([r['aircraft_id'] for r in hu],[val(r,'hold_s')/3600 for r in hu],color=RED);axes[1].set_xlabel('관측된 체공 대기 시간');axes[1].set_title('공중 미완료 8편');axes[1].set_xlim(0,45)
    save(fig,'holds','체공 대기는 조종사 누적 hold_s를 사용한다. 완료편만 보면 긴 미완료 대기가 빠진다. 공중 미완료 8편은 아직 끝나지 않은 관측 하한이며, 최종 대기시간이 아니다.')
    m=S['source_minimum_pair']['minimum_3d'];pair=S['source_minimum_pair']['aircraft_ids'];trace=read('minimum_pair_trace.csv');fig,axes=plt.subplots(1,2,figsize=(10,4.4),layout='constrained')
    for key,label,col in [('horizontal_m','수평 거리',NAVY),('vertical_m','수직 거리',TEAL)]:axes[0].plot([val(r,'relative_s') for r in trace],[val(r,key) for r in trace],'.-',c=col,label=label,ms=3,lw=.8)
    axes[0].axvline(0,c=RED,ls='--');axes[0].set_xlabel('최소 기록 시각 대비 초');axes[0].set_ylabel('거리 m');axes[0].legend();axes[0].set_title('반올림 궤적의 독립 대조')
    for aid,fid,col in zip(pair,m['flight_ids'],[NAVY,RED]):
        pts=[r for r in read('critical_tracks.csv') if r['aircraft_id']==aid and abs(val(r,'t')-m['time_s'])<40]
        lat0,lon0=m['positions'][0][:2];axes[1].plot([(val(r,'lon')-lon0)*111320*math.cos(math.radians(lat0)) for r in pts],[(val(r,'lat')-lat0)*111320 for r in pts],'.-',c=col,label=aid+' '+fid,ms=3)
    axes[1].set_aspect('equal');axes[1].set_xlabel('최소 지점 동서 거리 m');axes[1].set_ylabel('남북 거리 m');axes[1].legend(fontsize=8);axes[1].set_title('climb 과 hold 경로의 근접')
    save(fig,'minimum_pair','원래 proximity 기록의 최소 3D 거리 1.645070m와, 반올림 위치를 독립 계산한 1.651421m가 같은 기체 쌍·시각을 지시했다. 표본 간 연속 최소거리와 기체 형상 충돌은 계산하지 않았다.')
    fig,axes=plt.subplots(1,2,figsize=(10,4.4),layout='constrained');ph=read('screen_phase_counts.csv')[:8]
    axes[0].barh([r['phase_pair'] for r in ph][::-1],[val(r,'samples') for r in ph][::-1],color=RED);axes[0].set_xlabel('근접 조건을 만족한 기체 쌍 표본 수')
    sh=read('screen_hourly.csv');axes[1].bar([val(r,'hour') for r in sh],[val(r,'samples') for r in sh],color=BLUE);axes[1].set_xlabel('누적 시각 시');axes[1].set_ylabel('기체 쌍 표본 수');axes[1].set_title('표본 간격은 최대 약 1.6초')
    save(fig,'proximity_screen','tracks의 climb·cruise·descent·hold·landing 단계 쌍에서 수평<120m 및 수직<45m를 동시에 검사했다. 실제 airborne 플래그가 궤적 파일에 없으므로 단계 기반 보조 진단이다. 표본 수를 초·사고 수·법정 위반 수로 바꾸지 않는다.')
    fig,axes=plt.subplots(1,2,figsize=(10,4.4),layout='constrained');warn=S['battery_warning_flights']
    axes[0].bar(['낮음','위험','고갈'],[warn['battery_low'],warn['battery_critical'],warn['battery_depleted']],color=[GOLD,RED,NAVY]);axes[0].set_ylabel('경고가 기록된 고유 편수');axes[0].set_ylim(0,1000)
    for i,n in enumerate([warn['battery_low'],warn['battery_critical'],warn['battery_depleted']]):axes[0].text(i,n+10,n,ha='center')
    x=[r for r in F if r['actual_departure_s']!=''];axes[1].scatter([val(r,'hold_s')/60 for r in x],[val(r,'energy_deficit_kwh') for r in x],s=12,c=RED,alpha=.6);axes[1].set_xscale('symlog',linthresh=1);axes[1].set_yscale('symlog',linthresh=1);axes[1].set_xlabel('기록된 체공 대기 분');axes[1].set_ylabel('대표 모형 에너지 부족량 kWh');axes[1].set_title('record_only 에너지 정책')
    save(fig,'energy','경고는 서로 중복되는 단계이며 합산하지 않는다. 대표 에너지 모형은 record_only로 고갈 시 비행을 물리적으로 중단시키지 않는다. 장시간 대기와 고갈 경고가 남으므로 실제 배터리로 운항 가능한 실적으로 해석하지 않는다.')
    (OUT/'figure_captions.json').write_text(json.dumps(CAP,ensure_ascii=False,indent=2),encoding='utf-8')
    print('FIGURES',len(CAP),flush=True)

if __name__=='__main__':main()

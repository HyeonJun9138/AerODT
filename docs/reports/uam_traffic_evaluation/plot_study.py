"""Publication figures from extracted and measured study data only."""
from pathlib import Path
from collections import defaultdict, Counter
import csv
import json
import math
import statistics as st
import sys
import numpy as np
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib.ticker import MaxNLocator, FuncFormatter

ROOT=Path(__file__).resolve().parents[3]
OUT=ROOT/'data/workspace/documents/20261007_uam_traffic_evaluation'
FIG=OUT/'figures';FIG.mkdir(exist_ok=True)
plt.rcParams.update({'font.family':'Malgun Gothic','font.size':11,'axes.titlesize':14,'axes.titleweight':'bold',
    'axes.labelsize':11,'axes.spines.top':False,'axes.spines.right':False,'axes.unicode_minus':False,
    'axes.edgecolor':'#A9B6C0','grid.color':'#DCE4EB','grid.alpha':.8,'savefig.facecolor':'white',
    'svg.fonttype':'path','figure.dpi':120})
NAVY='#163E65';TEAL='#008D88';RED='#D45A49';GOLD='#C89525';BLUE='#4695BF';GREY='#8395A5'
COLORS=[NAVY,TEAL,BLUE,GOLD,RED,GREY,'#855EAC']
LAYOUT={'compact':'공통회랑','linear':'공통유도로','y_merge':'공통합류','twin':'2군 분산','fan':'4갈래 분산','ring':'단방향 순환','compact_independent':'집중 독립경로'}
COND={'normal':'정상','single_closure':'FATO 1개 폐쇄','all_closure':'목적지 전면 폐쇄','geometry_guard':'기하 분리 확인'}
REGION={'seoul':'서울','ulsan':'울산'}
CAPTIONS={}

def read(path):
    with path.open(encoding='utf-8-sig',newline='') as f:return list(csv.DictReader(f))

def fnum(row,key):
    return float(row[key]) if row.get(key) not in (None,'') else np.nan

def save(fig,name,caption):
    fig.savefig(FIG/(name+'.png'),dpi=210,bbox_inches='tight',pad_inches=.12)
    fig.savefig(FIG/(name+'.svg'),bbox_inches='tight',pad_inches=.12)
    plt.close(fig);CAPTIONS[name]=caption

def grid(ax):ax.grid(axis='y',zorder=0);ax.set_axisbelow(True)

def setup_maps(frozen):
    net=frozen['network'];ports=frozen['ports']
    all_places={x['id']:x for x in [*net['nodes'],*net['fatos']]}
    for region in ('seoul','ulsan'):
        subset=[p for p in ports if (p['latitude']>36)==(region=='seoul')]
        chosen={'VP001','VP002'} if region=='seoul' else {'VP024','VP021'}
        center=(st.mean(p['longitude'] for p in subset),st.mean(p['latitude'] for p in subset))
        def xy(p):return ((p['longitude']-center[0])*111.32*math.cos(math.radians(center[1])),(p['latitude']-center[1])*111.32)
        fig,ax=plt.subplots(figsize=(10.8,6.8),layout='constrained')
        for link in net['links']:
            a=all_places.get(link['from']);b=all_places.get(link['to'])
            if not a or not b or (a['latitude']>36)!=(region=='seoul'):continue
            x,y=zip(xy(a),xy(b));ax.plot(x,y,color={'C':GOLD,'F':BLUE,'G':TEAL}.get(link['segment'],GREY),lw=.7,alpha=.5)
        for p in subset:
            x,y=xy(p);selected=p['id'] in chosen
            ax.scatter(x,y,s=90 if selected else 34,c=RED if selected else NAVY,edgecolor='white',linewidth=.7,zorder=4)
            text=p['id'].replace('VP','')+(' '+p['name'].split(',')[0] if selected else '')
            offset=(5,-18) if p['id']=='VP001' else (5,7)
            ax.annotate(text,(x,y),xytext=offset,textcoords='offset points',fontsize=11 if not selected else 12,fontweight='bold' if selected else 'normal')
        ax.set_aspect('equal');ax.set_xlabel('동서 거리 km');ax.set_ylabel('남북 거리 km')
        ax.set_title(('서울·수도권' if region=='seoul' else '울산')+' 저장 항로망과 다기체 시험 대상')
        ax.grid(alpha=.4);ax.margins(.13)
        ax.annotate('N',xy=(.96,.93),xytext=(.96,.78),xycoords='axes fraction',ha='center',arrowprops={'arrowstyle':'->','color':NAVY,'lw':1.6},color=NAVY)
        save(fig,'network_'+region,'저장된 WGS84 좌표를 지역 평면 거리로 투영한 항로망. 붉은 점은 native 반복 시험의 두 시설이며, 숫자는 VP 시설 ID다. 시설명과 좌표는 부록에 수록했다. 배경 지형·장애물 검증을 포함하지 않는다.')

def demand():
    hours=read(OUT/'tables/planned_hourly_demand.csv');od=read(OUT/'tables/planned_od.csv')
    fig,ax=plt.subplots(figsize=(10.6,4.8),layout='constrained')
    ax.bar([r['hour'] for r in hours],[int(r['planned_departures']) for r in hours],color=NAVY,width=.75)
    ax.set(xlabel='계획 출발 시각 시',ylabel='계획 편수',title='보존된 울산 운항표 1,141편의 시간대별 수요');grid(ax)
    save(fig,'planned_demand','보존된 80대·1,141편 계획 CSV의 집계다. 실제 여객 수요 조사나 1,141편 전편 운항 완료 실적이 아니다. 06시는 06:30 이후의 부분 시간대다.')
    ids=sorted({r['origin'] for r in od}|{r['destination'] for r in od});index={x:i for i,x in enumerate(ids)}
    values=np.zeros((len(ids),len(ids)))
    for r in od:values[index[r['origin']],index[r['destination']]]=int(r['flights'])
    fig,ax=plt.subplots(figsize=(9,7.4),layout='constrained');im=ax.imshow(values,cmap='Blues')
    ax.set_xticks(range(len(ids)),ids,rotation=45,ha='right');ax.set_yticks(range(len(ids)),ids)
    for i in range(len(ids)):
        for j in range(len(ids)):
            if values[i,j]:ax.text(j,i,str(int(values[i,j])),ha='center',va='center',fontsize=8,color='white' if values[i,j]>values.max()*.55 else NAVY)
    ax.set(xlabel='목적지',ylabel='출발지',title='보존 운항표의 출발지와 목적지 연결');fig.colorbar(im,ax=ax,label='계획 편수',shrink=.78)
    save(fig,'planned_od','같은 계획 CSV의 OD 편수. 노선별 비대칭과 시설 집중도를 보여주는 입력 자료이며 native 반복 시험의 수요와 구분한다.')

def reservation():
    old=read(ROOT/'data/workspace/documents/20261007_vertiport_capacity/data/main_runs.csv')
    summary=read(OUT/'tables/reservation_summary.csv')
    layout_order=['compact','linear','twin','fan','compact_independent']
    fig,axs=plt.subplots(1,2,figsize=(11.4,5.4),layout='constrained')
    for i,layout in enumerate(layout_order):
        demand=sorted({float(r['demand_mov_h']) for r in old if r['layout']==layout and r['sectors']=='4'})
        means=[];errs=[]
        for d in demand:
            v=[float(r['throughput_mov_h']) for r in old if r['layout']==layout and r['sectors']=='4' and float(r['demand_mov_h'])==d]
            means.append(st.mean(v));errs.append(2.093024054*st.stdev(v)/math.sqrt(len(v)))
        axs[0].plot(demand,means,'o-',color=COLORS[i],label=LAYOUT[layout]);axs[0].fill_between(demand,np.array(means)-errs,np.array(means)+errs,color=COLORS[i],alpha=.13)
        data=sorted([r for r in summary if r['group']=='service_screen' and r['label']==layout],key=lambda r:float(r['demand_mov_h']))
        x=[float(r['demand_mov_h']) for r in data];y=[float(r['p95_arrival_delay_s'])/60 for r in data]
        axs[1].plot(x,y,'o-',color=COLORS[i],label=LAYOUT[layout])
    axs[0].plot([30,180],[30,180],'--',c=GREY,lw=1);axs[0].set(xlabel='요청 이착륙 합계 회/시간',ylabel='관측 창 처리 회/시간',title='기존 4,640회 중 기본 처리량 비교')
    axs[1].axhline(5,c=RED,ls='--',lw=1);axs[1].set_yscale('symlog',linthresh=5)
    axs[1].set_ylim(bottom=0);axs[1].set_yticks([0,1,3,5,10,30,100,300]);axs[1].yaxis.set_major_formatter(FuncFormatter(lambda x,pos:f'{x:g}'))
    axs[1].set(xlabel='요청 이착륙 합계 회/시간',ylabel='도착 예약 지연 p95 분',title='추가 반복의 낮은 수요 구간 탐색')
    for a in axs:grid(a)
    axs[0].legend(fontsize=8.5,loc='upper left');axs[1].text(16,5.7,'연구용 선별 기준 5분',color=RED,fontsize=9)
    save(fig,'capacity_and_delay','왼쪽은 기존 시드 1001~1020의 평균과 95% CI, 오른쪽은 새 시드 2001~2020의 평균이다. 모두 K=4, FATO 4개·주기장 12개다. 오른쪽 세로축은 5분 이하 선형, 초과 로그 눈금이다. 지연은 출발지에서 흡수하는 예약 지연이며 공중 체공시간이 아니다.')
    labels=list(LAYOUT);demands=[15,30,45,60,75,90]
    matrix=np.zeros((len(labels),len(demands)))
    for i,l in enumerate(labels):
        for j,d in enumerate(demands):
            r=next(r for r in summary if r['group']=='service_screen' and r['label']==l and float(r['demand_mov_h'])==d)
            matrix[i,j]=1 if r['service_screen_pass']=='True' else 0
    from matplotlib.colors import ListedColormap
    fig,ax=plt.subplots(figsize=(10.6,5.0),layout='constrained');ax.imshow(matrix,cmap=ListedColormap(['#F5DAD6','#CCE8E2']),vmin=0,vmax=1,aspect='auto')
    ax.set_xticks(range(6),demands);ax.set_yticks(range(len(labels)),[LAYOUT[x] for x in labels]);ax.set(xlabel='시험 수요 회/시간',title='지연과 대기 누적 조건을 함께 만족한 시험점')
    for i in range(len(labels)):
        for j in range(6):ax.text(j,i,'통과' if matrix[i,j] else '미충족',ha='center',va='center',color=NAVY,fontsize=10)
    save(fig,'service_screen','각 조건 20회. 도착 지연 p95의 반복 평균 95% t 신뢰구간 상단 ≤ 5분, 출발지 대기 증가 평균 ≤ 방문 1건/시간을 동시에 적용했다. 유한시간·이산 수요 격자의 선별 결과이며 정확한 지속가능 용량이 아니다.')
    names=['base','stands16','turn6min','ideal_shared'];labels=['기준\n12주기장','주기장\n16개','평균 회전\n6분','이상적\n공동 배정']
    for condition,label in [('balanced','균등 방향'),('direction80','한 방향 80%'),('turn_cv06','회전시간 CV 0.6')]:
        fig,axs=plt.subplots(1,2,figsize=(10.8,4.7),layout='constrained')
        for a,metric,title,scale in [(axs[0],'throughput_mov_h','처리량 회/시간',1),(axs[1],'p95_arrival_delay_s','도착 예약 지연 p95 분',60)]:
            part=[next(r for r in summary if r['group']=='intervention' and r['label']==name+'_'+condition and float(r['demand_mov_h'])==120) for name in names]
            means=[float(r[metric])/scale for r in part];errors=[float(r[metric+'_ci95'])/scale for r in part]
            a.bar(range(4),means,yerr=errors,capsize=4,color=[GREY,BLUE,TEAL,NAVY]);a.set_xticks(range(4),labels);a.set_ylabel(title);grid(a)
            for j,y in enumerate(means):a.annotate(f'{y:.1f}',(j,y+errors[j]),xytext=(0,7),textcoords='offset points',ha='center',fontsize=10)
            a.margins(y=.2)
        fig.suptitle('수요 120회/시간에서의 개선안 비교 · '+label,fontsize=14,fontweight='bold')
        save(fig,'interventions_'+condition,'새 시드 20회, 같은 요청 수요를 공유한 비교. 주기장 16개와 회전 6분은 각각 독립 변화다. 이상적 공동 배정은 독립 공역·지상경로와 전체 주기장 공유를 가정한 대조군이며 실제 부지에서 달성된 운영 성능이 아니다. 오차막대는 반복 평균의 95% t 신뢰구간이다.')

def native_figures():
    cases=read(OUT/'tables/native_cases.csv')
    if not cases:return
    flights=read(OUT/'tables/native_flights.csv');summary=read(OUT/'tables/native_summary.csv')
    for region in ('seoul','ulsan'):
        if not any(r['region']==region for r in cases):continue
        fig,axs=plt.subplots(1,2,figsize=(11.2,4.8),layout='constrained')
        for k,condition in enumerate(COND):
            data=sorted([r for r in summary if r['region']==region and r['condition']==condition],key=lambda r:float(r['interval_s']))
            if not data:continue
            x=np.array([float(r['interval_s']) for r in data]);shift=(k-1.5)*5
            for a,metric,unit in [(axs[0],'completed',1),(axs[1],'departure_delay_p95_s',60)]:
                y=np.array([fnum(r,metric+'_mean')/unit for r in data]);lo=np.array([fnum(r,metric+'_min')/unit for r in data]);hi=np.array([fnum(r,metric+'_max')/unit for r in data])
                a.errorbar(x+shift,y,yerr=[y-lo,hi-y],marker='o',capsize=3,color=COLORS[k],label=COND[condition],lw=1.6)
        axs[0].set(ylim=(0,8.6),ylabel='GATE까지 완료한 편수 / 계획 8편',title='1시간 안의 임무 완료')
        axs[1].set(ylabel='출발 지연 p95 분',title='계획 시각부터 실제 off-block까지')
        for a in axs:a.set_xticks([30,120,240],['30초','120초','240초']);a.set_xlabel('각 출발지의 계획 출발 간격');grid(a)
        axs[0].legend(fontsize=8.5,loc='lower right');fig.suptitle(REGION[region]+' 실제 항로의 native 반복 결과',fontsize=15,fontweight='bold')
        save(fig,'native_performance_'+region,'각 점은 시드 3회의 평균, 범위는 최솟값과 최댓값이다. 지역당 두 시설·8편의 유한 수요 묶음이며 시간당 지속가능 용량 시험이 아니다. 출발 지연은 off_block 사건의 시각에서 원래 요청 시각을 뺀 값이다. 미완료 편을 분모에서 제외하지 않았다.')
    fig,axs=plt.subplots(1,2,figsize=(11.0,4.8),layout='constrained')
    for a,region in zip(axs,('seoul','ulsan')):
        for k,condition in enumerate(COND):
            part=[r for r in cases if r['region']==region and r['condition']==condition]
            if not part:continue
            x=np.array([float(r['interval_s']) for r in part])+(k-1.5)*8
            y=[fnum(r,'minimum_sampled_3d_m') for r in part]
            a.scatter(x,y,label=COND[condition],s=36,c=COLORS[k],alpha=.85)
        a.set_xticks([30,120,240],['30초','120초','240초']);a.set(xlabel='계획 출발 간격',ylabel='시험별 최소 표본 3차원 거리 m',title=REGION[region]);grid(a)
    axs[0].legend(fontsize=8,loc='upper right')
    save(fig,'native_proximity','기본 72조건의 공중 기체 쌍을 1초마다 관측한 최소 3차원 거리다. 접근 시 폐쇄 18조건은 장애 대응 절에 별도 제시한다. 120 m 수평·45 m 수직 동시 미달 점검과 다르며 표본 사이 거리나 법정 분리 적합성을 보증하지 않는다.')
    phases=read(OUT/'tables/screen_phases.csv')
    totals=Counter()
    for r in phases:totals[r['phase_pair']]+=int(r['pair_seconds'])
    top=totals.most_common(8)
    fig,ax=plt.subplots(figsize=(10.5,4.8),layout='constrained')
    ax.barh([p for p,n in top][::-1],[n for p,n in top][::-1],color=RED)
    ax.set(xlabel='연구용 근접 점검에 해당한 기체 쌍·초',title='근접 구간이 발생한 비행 단계');ax.grid(axis='x',alpha=.5)
    save(fig,'screen_phase_pairs','수평 120 m 미만이면서 수직 45 m 미만인 표본의 합이다. 한 시각에 여러 쌍이 있으면 각각 집계한다. 단계 이름은 원시 로그 명칭이며 hold는 대기, landing은 착륙, takeoff는 이륙이다. 사고 횟수 또는 인증 위반 건수가 아니다.')
    for region in ('seoul','ulsan'):
        normal=next((r for r in cases if r['region']==region and r['interval_s']=='120' and r['condition']=='normal' and r['seed']=='2001'),None)
        if normal is None:normal=next((r for r in cases if r['region']==region and r['condition']=='normal'),None)
        if normal is None:continue
        run=ROOT/'data/workspace/logs/runs'/normal['run_id'];tracks=defaultdict(list)
        for line in (run/'events.jsonl').open(encoding='utf-8'):
            r=json.loads(line)
            if r['event']=='observation':
                for state in r['data']['states']:
                    if state['airborne']:tracks[state['aircraft_id']].append(state)
        fig,ax=plt.subplots(figsize=(10.5,6.0),layout='constrained')
        for i,(aid,seq) in enumerate(sorted(tracks.items())):
            ax.plot([s['longitude_deg'] for s in seq],[s['latitude_deg'] for s in seq],lw=1.3,label=aid,color=plt.cm.tab10(i),alpha=.85)
        ax.set_aspect(1/math.cos(math.radians(37.5 if region=='seoul' else 35.5)))
        ax.ticklabel_format(style='plain',useOffset=False);ax.set(xlabel='경도 °E',ylabel='위도 °N',title=REGION[region]+' 8대의 실제 시뮬레이션 비행 궤적');ax.grid(alpha=.4)
        ax.legend(ncol=4,fontsize=8,loc='upper center',bbox_to_anchor=(.5,-.12))
        save(fig,'native_tracks_'+region,f"{normal['case']}의 5초 기록. 공중 구간의 관측 궤적이며 계획선을 실제 비행처럼 대체하지 않았다. run_id {normal['run_id']}.")
        part=[r for r in flights if r['case']==normal['case']]
        fig,ax=plt.subplots(figsize=(10.5,5.5),layout='constrained')
        for i,r in enumerate(part):
            request=fnum(r,'requested_s');off=fnum(r,'actual_off_s');takeoff=fnum(r,'takeoff_s');td=fnum(r,'touchdown_s');end=fnum(r,'completed_s')
            if not np.isnan(takeoff):ax.barh(i,(takeoff-request)/60,left=(request-23400)/60,color=GOLD,height=.6)
            if not np.isnan(td):ax.barh(i,(td-takeoff)/60,left=(takeoff-23400)/60,color=BLUE,height=.6)
            if not np.isnan(td):ax.barh(i,((end if not np.isnan(end) else 27000)-td)/60,left=(td-23400)/60,color=TEAL,height=.6)
        ax.set_yticks(range(len(part)),[r['flight_id'] for r in part]);ax.invert_yaxis();ax.set(xlabel='06:30 이후 분',title=REGION[region]+' 기체별 운항 진행')
        from matplotlib.patches import Patch
        ax.legend(handles=[Patch(color=GOLD,label='계획 시각~이륙'),Patch(color=BLUE,label='이륙~접지'),Patch(color=TEAL,label='접지~GATE 또는 관측 끝')],ncol=3,fontsize=9)
        ax.grid(axis='x',alpha=.4)
        save(fig,'mission_timeline_'+region,'사건 로그로 구분한 운항 단계다. 황색은 출발 대기·탑승·택시·이륙 준비를 포함한다. 청색에는 공중 대기가 포함되며, 녹색은 접지 뒤 GATE 이동이다. 관측 끝에서 미완료인 편은 완료로 표시하지 않았다.')
        matching=[r for r in cases if r['region']==region and r['interval_s']==normal['interval_s'] and r['seed']==normal['seed'] and r['condition'] in ('normal','all_closure')]
        if len(matching)==2:
            fig,axs=plt.subplots(2,1,figsize=(10.5,6.3),sharex=True,layout='constrained')
            for r in matching:
                series=read(ROOT/'data/workspace/logs/runs'/r['run_id']/'timeseries.csv');c=NAVY if r['condition']=='normal' else RED
                x=[fnum(v,'elapsed_s')/60 for v in series]
                for a,key in zip(axs,['completed','holding']):a.plot(x,[fnum(v,key) for v in series],label=COND[r['condition']],c=c,lw=2)
                if r['closure_time_s']:
                    lo=(float(r['closure_time_s'])-23400)/60
                    for a in axs:a.axvspan(lo,lo+10,color=RED,alpha=.10)
            axs[0].set(ylabel='GATE 완료 편수',title=REGION[region]+' 폐쇄 전후의 운항 진행');axs[1].set(ylabel='공중 대기 기체 수',xlabel='06:30 이후 분')
            for a in axs:grid(a);a.yaxis.set_major_locator(MaxNLocator(integer=True))
            axs[0].legend(ncol=2,fontsize=9)
            save(fig,'closure_recovery_'+region,'같은 수요 시드의 정상/목적지 전면 폐쇄 비교. 음영은 600초 폐쇄다. 최초 두 대가 공중에 있을 때 주입했으며 지역별 비행시간에 따라 도착 이전에 복구될 수 있다. 유한 수요 묶음의 처리 경과이며 정상상태 처리량 회복률이 아니다.')

def main():
    frozen=json.loads((OUT/'inputs/frozen.json').read_text(encoding='utf-8'))
    setup_maps(frozen);demand();reservation();native_figures();policy_figures()
    (OUT/'figure_captions.json').write_text(json.dumps(CAPTIONS,ensure_ascii=False,indent=2),encoding='utf-8')
    print('FIGURES',len(CAPTIONS))

def policy_figures():
    cases=read(OUT/'tables/native_cases.csv')
    worst=min(cases,key=lambda r:fnum(r,'minimum_sampled_3d_m'))
    raw=json.loads((OUT/'native'/(worst['case']+'.json')).read_text(encoding='utf-8'));pair=raw['minimum_pair']
    near=read(ROOT/'data/workspace/logs/runs'/worst['run_id']/'pair_screen.csv')
    part=[r for r in near if {r['a'],r['b']}=={pair['a'],pair['b']} and abs(float(r['time_s'])-pair['time_s'])<=30]
    fig,ax=plt.subplots(figsize=(10.5,4.2),layout='constrained')
    x=[float(r['time_s'])-pair['time_s'] for r in part]
    ax.scatter(x,[float(r['horizontal_m']) for r in part],c=NAVY,s=40,label='수평 거리')
    ax.scatter(x,[float(r['vertical_m']) for r in part],c=TEAL,s=40,marker='s',label='수직 거리')
    ax.axvline(0,c=RED,lw=1,ls='--');ax.set_ylim(bottom=0)
    ax.set(xlabel='최소 거리 표본 시각 대비 초',ylabel='거리 m',title=f"최소 거리 사례  {pair['a']} / {pair['b']}  {pair['distance_m']:.3f} m")
    ax.legend(ncol=2,fontsize=11);grid(ax)
    save(fig,'closest_pair_diagnostic',f"{worst['case']}, run_id {worst['run_id']}. 수평·수직 동시 미달로 기록된 동일 기체 쌍의 1초 표본만 표시했다. 최소 시점의 단계는 {pair['phase_a']}와 {pair['phase_b']}다. 점이 없는 구간의 거리를 보간하거나 추정하지 않았다.")
    fig,axs=plt.subplots(2,1,figsize=(10.6,6.7),layout='constrained')
    groups=[(r,i) for r in ('seoul','ulsan') for i in (30,120,240)]
    for k,(cond,label) in enumerate([('normal','기본 독립 가정'),('geometry_guard','기하 분리 적용')]):
        for ax,key in zip(axs,['screen_pair_seconds','completed']):
            y=[]
            for region,interval in groups:
                part=[r for r in cases if r['region']==region and r['condition']==cond and float(r['interval_s'])==interval]
                y.append(st.mean(fnum(r,key) for r in part) if part else np.nan)
            ax.bar(np.arange(6)+(k-.5)*.33,y,width=.32,label=label,color=NAVY if k==0 else TEAL)
    for ax in axs:
        ax.set_xticks(range(6),[REGION[r]+' '+str(i)+'초' for r,i in groups]);ax.grid(axis='y',alpha=.4)
    axs[0].set(ylabel='반복당 근접 기체 쌍초',title='독립 FATO와 혼합 이착륙의 분리 가정 비교');axs[0].legend(ncol=2,fontsize=9)
    axs[1].set(ylabel='GATE 완료 편수 / 계획 8편',ylim=(0,8.7))
    save(fig,'geometry_tradeoff','같은 지역·출발 간격·시드에서 두 분리 가정을 함께 해제한 비교. 각 막대는 3회 평균이다. 표본 근접 감소와 1시간 완료를 함께 확인하며 실제 운항 적용이 끝난 설정으로 해석하지 않는다.')
    names={'normal':'정상','approach_single_closure':'접근 시 F2 폐쇄','approach_all_closure':'접근 시 전면 폐쇄'}
    chosen=[r for r in cases if r['region']=='seoul' and r['interval_s']=='120' and r['seed']=='2001' and r['condition'] in names]
    if len(chosen)==3:
        fig,axs=plt.subplots(2,1,figsize=(10.5,5.5),sharex=True,layout='constrained')
        for r in chosen:
            series=read(ROOT/'data/workspace/logs/runs'/r['run_id']/'timeseries.csv')
            c={'normal':NAVY,'approach_single_closure':GOLD,'approach_all_closure':RED}[r['condition']]
            for ax,key in zip(axs,['completed','holding']):
                ax.plot([fnum(s,'elapsed_s')/60 for s in series],[fnum(s,key) for s in series],lw=2,c=c,label=names[r['condition']])
            if r['condition']=='approach_all_closure' and r['closure_time_s']:
                lo=(float(r['closure_time_s'])-23400)/60
                for ax in axs:ax.axvspan(lo,lo+10,color=RED,alpha=.12)
        axs[0].set(ylabel='GATE 완료 편수',title='서울 접근 요청 직후 600초 폐쇄');axs[1].set(ylabel='공중 대기 기체 수',xlabel='06:30 이후 분')
        for ax in axs:grid(ax);ax.yaxis.set_major_locator(MaxNLocator(integer=True))
        axs[0].legend(fontsize=9,ncol=3)
        save(fig,'approach_closure_seoul','계획 간격 120초·시드 2001의 정상 및 접근 시 폐쇄 비교. 음영은 전면 폐쇄 구간이다. 같은 수요와 항로에서 도착 노출을 보장하도록 주입 시각을 보완했다. 1시간 종료 뒤의 완료는 추정하지 않았다.')
        fig,ax=plt.subplots(figsize=(10.5,4.8),layout='constrained')
        for r in chosen:
            run=ROOT/'data/workspace/logs/runs'/r['run_id']
            rows=read(run/'pair_screen.csv') if (run/'pair_screen.csv').exists() else []
            times=sorted((fnum(s,'time_s')-23400)/60 for s in rows)
            c={'normal':NAVY,'approach_single_closure':GOLD,'approach_all_closure':RED}[r['condition']]
            ax.step([0]+times+[60],[0]+list(range(1,len(times)+1))+[len(times)],where='post',lw=2,c=c,label=names[r['condition']])
            if r['condition']=='approach_all_closure':
                lo=(float(r['closure_time_s'])-23400)/60;ax.axvspan(lo,lo+10,color=RED,alpha=.12)
        ax.set(xlabel='06:30 이후 분',ylabel='누적 근접 기체 쌍초',title='접근 중 폐쇄에서의 연구용 근접 점검');grid(ax);ax.legend(fontsize=9)
        save(fig,'approach_closure_risk','서울 120초·시드 2001, 수평 120 m 및 수직 45 m 동시 미달의 누적 기체 쌍초. 1초 원시 점검 표본으로 계산했다. 음영은 전면 폐쇄이며 여러 쌍의 누적을 허용한다. 사고 건수나 법정 위반 수가 아니다.')

if __name__=='__main__':main()

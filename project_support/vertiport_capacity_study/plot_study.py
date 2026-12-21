"""Publication figures and machine-readable summaries of the reservation study."""
from pathlib import Path
import csv
import json
import math
import statistics
from collections import defaultdict
import numpy as np
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib.patches import Circle, Rectangle, FancyArrowPatch
from capacity_model import OUT, Config, LAYOUTS, upper_bound, write_csv

FIG=OUT/'figures'
FIG.mkdir(parents=True,exist_ok=True)
plt.rcParams.update({'font.family':'Malgun Gothic','font.size':13,'axes.unicode_minus':False,
    'axes.spines.top':False,'axes.spines.right':False,'axes.titleweight':'bold',
    'savefig.facecolor':'white','figure.facecolor':'white','svg.fonttype':'path',
    'axes.labelcolor':'#243746','text.color':'#142d40','axes.edgecolor':'#a4b1bc',
    'grid.color':'#dde5ec','grid.alpha':.8})
COLORS=dict(zip(LAYOUTS,['#c35d4d','#ca982f','#8d6aa8','#3986b4','#149382','#60855f','#233d67']))
SHORT={'compact':'집중 공통','linear':'선형','y_merge':'Y 공통합류','twin':'2군 분산',
       'fan':'4갈래 분산','ring':'순환형','compact_independent':'집중 독립'}
CAPTIONS={}

def save(fig,name,caption):
    fig.savefig(FIG/f'{name}.png',dpi=210,bbox_inches='tight')
    fig.savefig(FIG/f'{name}.svg',bbox_inches='tight')
    plt.close(fig)
    CAPTIONS[name]=caption

def read(name):
    rows=list(csv.DictReader((OUT/'data'/name).open(encoding='utf-8-sig')))
    for r in rows:
        for k,v in r.items():
            try:r[k]=float(v)
            except ValueError:pass
    return rows

def avg_ci(rows,key):
    v=[r[key] for r in rows]
    mean=statistics.mean(v)
    t=2.093 if len(v)==20 else (4.303 if len(v)==3 else 1.96)
    ci=t*statistics.stdev(v)/math.sqrt(len(v)) if len(v)>1 else 0
    return mean,ci

def pick(rows,**kwargs):
    return [r for r in rows if all(r[k]==v for k,v in kwargs.items())]

def diagram(ax,kind):
    ax.set(xlim=(-3.3,3.3),ylim=(-2.75,2.75),aspect='equal')
    ax.axis('off')
    def edge(a,b,color='#517d94',width=2):
        ax.plot([a[0],b[0]],[a[1],b[1]],color=color,lw=width,zorder=1)
    def pad(x,y,n):
        ax.add_patch(Circle((x,y),.30,fc='#e5f3ef',ec='#218c7e',lw=1.6,zorder=3))
        ax.text(x,y,f'F{n}',ha='center',va='center',fontsize=13,zorder=4)
    def stand(x,y,label):
        ax.add_patch(Rectangle((x-.65,y-.24),1.3,.48,fc='#f0f2f5',ec='#7b8c9b',zorder=2))
        ax.text(x,y,label,ha='center',va='center',fontsize=11,zorder=4)
    def gate(x,y,n):
        ax.text(x,y,f'E{n}',ha='center',va='center',color='#285b97',fontsize=13,fontweight='bold')
    if kind in ('compact','compact_independent'):
        points=[(-.7,-.5),(.7,-.5),(-.7,.5),(.7,.5)]
        for n,(x,y) in enumerate(points,1):
            pad(x,y,n)
            if kind=='compact':edge((x,y),(0,1.6))
            else:
                q=(x*3,y*4);edge((x,y),q);gate(*q,n)
        if kind=='compact':
            for i,x in enumerate((-2,-.7,.7,2),1):edge((0,1.6),(x,2.3));gate(x,2.45,i)
            ax.scatter([0],[1.6],c='#c35d4d',s=100,zorder=5)
            ax.text(0,1.13,'공통 보호구역',ha='center',fontsize=11,color='#a54336')
        stand(0,-1.8,'주기장 12')
    elif kind=='linear':
        ax.plot([-2.6,2.6],[-.75,-.75],color='#c35d4d',lw=5)
        for n,x in enumerate((-2.1,-.7,.7,2.1),1):
            pad(x,.1,n);edge((x,.1),(x,1.9));gate(x,2.2,n);edge((x,.1),(x,-.75))
        stand(0,-1.65,'주기장 12');ax.text(0,-1.08,'공통 유도로 45초',ha='center',fontsize=11)
    else:
        points=[(-1.65,-1.25),(1.65,-1.25),(-1.65,1.25),(1.65,1.25)]
        for n,(x,y) in enumerate(points,1):
            pad(x,y,n)
            if kind!='twin':
                stand(x*.52,y*.50,'3개')
                edge((x,y),(x*.52,y*.50),'#9faeb7')
            else:
                edge((x,y),(x*.52,0),'#9faeb7')
            if kind=='y_merge':edge((x,y),(0,0))
            else:edge((x,y),(x*1.65,y*1.65));gate(x*1.75,y*1.75,n)
        if kind=='y_merge':
            for n,(x,y) in enumerate([(-2.8,0),(2.8,0),(0,2.4),(0,-2.4)],1):edge((0,0),(x,y));gate(x,y,n)
            ax.scatter([0],[0],s=130,c='#c35d4d',zorder=5)
        if kind=='twin':
            for x in (-2.1,.35):
                ax.add_patch(Rectangle((x,-1.75),1.75,3.5,fill=False,ec='#c58e39',ls='--',lw=1.4))
            stand(-.86,0,'6개');stand(.86,0,'6개')
        if kind=='ring':
            ax.add_patch(Circle((0,0),1.0,fill=False,ec='#c58e39',lw=3))
            ax.annotate('',xy=(.99,.05),xytext=(.88,.48),arrowprops={'arrowstyle':'->','color':'#c58e39','lw':2})
    ax.set_title(LAYOUTS[kind],fontsize=15,pad=12)

def main():
    main=read('main_runs.csv');sens=read('sensitivity_runs.csv')
    summary=[]
    for layout in LAYOUTS:
        for k in (1,2,4,8):
            for demand in (30,60,90,120,150,180):
                rows=pick(main,layout=layout,sectors=k,demand_mov_h=demand)
                r={'layout':layout,'sectors':k,'demand_mov_h':demand,'n':len(rows)}
                for key in ('throughput_mov_h','p95_arrival_delay_s','p95_departure_delay_s','mean_delay_s','origin_backlog_growth_per_h'):
                    r[key],r[key+'_ci95']=avg_ci(rows,key)
                summary.append(r)
    write_csv(OUT/'data/main_summary.csv',summary)
    fig,axs=plt.subplots(2,3,figsize=(11.6,7.5))
    for ax,layout in zip(axs.ravel(),list(LAYOUTS)[:6]):diagram(ax,layout)
    fig.tight_layout(pad=2.0)
    save(fig,'01_layouts','배치의 위상 비교. 축척 없는 개념도이며 안전거리나 실제 부지 치수를 뜻하지 않는다. F는 FATO, E는 양방향 공역 접근 섹터다. 빨간 부분은 여러 흐름이 공유하는 자원이다.')

    fig,ax=plt.subplots(figsize=(11.4,4.0));ax.axis('off');ax.set(xlim=(0,11),ylim=(0,4))
    boxes=[(.2,2.25,2.3,1,'운항자와 Pilot\n방문 요청과 수행 보고'),(4.2,2.25,2.6,1,'PSU P0\n순서와 시간창 예약'),(8.5,2.25,2.3,1,'버티포트 운영자\n자원 가용성 제공'),(4.2,.3,2.6,1,'Pilot → Runtime\n유도와 물리 비행')]
    for x,y,w,h,t in boxes:
        ax.add_patch(Rectangle((x,y),w,h,fc='#edf4f8',ec='#5c7d91',lw=1.5));ax.text(x+w/2,y+h/2,t,ha='center',va='center',fontsize=12)
    for a,b in [((2.5,2.9),(4.2,2.9)),((4.2,2.5),(2.5,2.5)),((8.5,2.8),(6.8,2.8)),((5.5,2.25),(5.5,1.3))]:
        ax.add_patch(FancyArrowPatch(a,b,arrowstyle='-|>',mutation_scale=14,lw=1.7,color='#397b90'))
    ax.text(3.34,3.2,'요청',ha='center');ax.text(3.34,2.15,'슬롯과 대기',ha='center');ax.text(7.64,3.12,'점유와 폐쇄',ha='center')
    ax.text(1.6,.75,'계산 범위는 예약된 시간창\n기체 동역학은 별도 검증',ha='center',fontsize=11,color='#697c8c')
    save(fig,'02_psu_roles','P0는 모든 비교안에 동일하게 적용하는 예약 정책이다. 도착 순서로 방문을 접수하고 도착 경로·주기장·재출발 경로를 함께 확보한다. 비행 조종 명령은 PSU가 직접 생성하지 않는다.')

    ks=[1,2,4,8]
    mat=np.array([[upper_bound(Config(layout=l,sectors=k))[0] for k in ks] for l in LAYOUTS])
    fig,ax=plt.subplots(figsize=(9.8,5.6));im=ax.imshow(mat,cmap='YlGnBu',vmin=0,vmax=160,aspect='auto')
    ax.set(xticks=range(4),xticklabels=ks,yticks=range(7),yticklabels=[SHORT[l] for l in LAYOUTS],xlabel='양방향 접근 섹터 수 K',title='자원 작업량으로 계산한 이론 상한')
    for i in range(7):
        for j in range(4):ax.text(j,i,f'{mat[i,j]:.0f}',ha='center',va='center',color='white' if mat[i,j]>100 else '#173242',fontsize=14)
    fig.colorbar(im,ax=ax,label='이착륙 합계 회/시간');fig.tight_layout()
    save(fig,'03_bound_heatmap','상한은 FATO 4개, 주기장 12개, 회전시간 600초, 공역 자원 60초, FATO 75초를 가정한 작업량 계산이다. 동시운용 승인이나 실현 가능한 실적을 의미하지 않는다.')

    mat=np.array([[avg_ci(pick(main,layout=l,sectors=k,demand_mov_h=180),'throughput_mov_h')[0] for k in ks] for l in LAYOUTS])
    fig,ax=plt.subplots(figsize=(9.8,5.6));im=ax.imshow(mat,cmap='YlGnBu',vmin=0,vmax=160,aspect='auto')
    ax.set(xticks=range(4),xticklabels=ks,yticks=range(7),yticklabels=[SHORT[l] for l in LAYOUTS],xlabel='양방향 접근 섹터 수 K',title='수요 180회/시간에서 P0 예약 모형의 처리량')
    for i in range(7):
        for j in range(4):ax.text(j,i,f'{mat[i,j]:.1f}',ha='center',va='center',color='white' if mat[i,j]>100 else '#173242',fontsize=14)
    fig.colorbar(im,ax=ax,label='이착륙 합계 회/시간');fig.tight_layout()
    save(fig,'04_sim_heatmap','독립 시드 20회의 평균. 8시간 요청을 예약하고 2~6시간에 FATO 착륙·이륙 사건이 일어난 횟수를 센다. 과부하 수요에서의 유한시간 처리량이며 지속가능 용량과 다르다.')

    selected=['compact','linear','twin','fan','compact_independent']
    demands=[30,60,90,120,150,180]
    fig,ax=plt.subplots(figsize=(10,5.4))
    for l in selected:
        vals=[avg_ci(pick(main,layout=l,sectors=4,demand_mov_h=d),'throughput_mov_h') for d in demands]
        y=np.array([v[0] for v in vals]);e=np.array([v[1] for v in vals])
        ax.plot(demands,y,'o-',color=COLORS[l],label=SHORT[l]);ax.fill_between(demands,y-e,y+e,color=COLORS[l],alpha=.12)
    ax.plot(demands,demands,'--',color='#a6afb8',label='수요와 처리량 일치')
    ax.set(xlabel='요청 이착륙 합계 회/시간',ylabel='실행 시간창 내 처리 회/시간',ylim=(0,190),title='입출구 4개에서 수요를 늘렸을 때');ax.grid(axis='y');ax.legend(ncol=2,fontsize=11);fig.tight_layout()
    save(fig,'05_throughput_load','실선은 반복 평균, 음영은 평균의 95% t 신뢰구간이다. 이 신뢰구간은 입력 가정의 불확실성이 아니라 난수 수요에 따른 반복 오차만 나타낸다.')

    fig,ax=plt.subplots(figsize=(10,5.4))
    for l in selected:
        y=[avg_ci(pick(main,layout=l,sectors=4,demand_mov_h=d),'p95_arrival_delay_s')[0]/60 for d in demands]
        ax.plot(demands,y,'o-',label=SHORT[l],color=COLORS[l])
    ax.axhline(5,color='#c35d4d',ls='--',lw=1,label='연구용 지연 기준 5분')
    ax.set_yscale('symlog',linthresh=5);ax.set(xlabel='요청 이착륙 합계 회/시간',ylabel='도착 예약 지연 p95의 반복 평균 분',title='처리량이 유지되어도 출발지 대기는 커질 수 있다',ylim=(0,1200))
    ax.set_yticks([0,1,5,10,30,100,300,1000],labels=['0','1','5','10','30','100','300','1000'])
    ax.grid(axis='y');ax.legend(ncol=2,fontsize=11);fig.tight_layout()
    save(fig,'06_delay_load','도착 지연은 요청된 공역 진입시각에서 예약된 진입시각까지의 차이다. 이 대기는 출발지에서 흡수한다고 가정하며 공중 체공시간으로 해석하지 않는다. 세로축은 5분 이상을 로그 간격으로 표시한다.')

    fig,axs=plt.subplots(1,2,figsize=(11,4.9),gridspec_kw={'width_ratios':[1,1.8]});diagram(axs[0],'compact_independent')
    labels=['compact','fan','compact_independent'];x=np.arange(3)
    means=[];cis=[]
    for l in labels:
        m,e=avg_ci(pick(main,layout=l,sectors=4,demand_mov_h=180),'throughput_mov_h');means.append(m);cis.append(e)
    axs[1].bar(x,means,yerr=cis,capsize=4,color=[COLORS[l] for l in labels]);axs[1].set(xticks=x,xticklabels=[SHORT[l] for l in labels],ylabel='이착륙 합계 회/시간',title='집중 배치에 독립 경로를 부여한 대조군',ylim=(0,165));axs[1].grid(axis='y')
    for i,v in enumerate(means):axs[1].text(i,v+5,f'{v:.1f}',ha='center')
    fig.tight_layout()
    save(fig,'07_counterexample','집중 독립경로형은 네 공역 흐름·네 지상경로의 독립성이 확보되고 모든 FATO와 12개 주기장을 공동 배정할 수 있다는 이상적 대조군이다. 실제 좁은 부지에서 이 조건이 성립한다는 주장은 아니다.')

    fig,ax=plt.subplots(figsize=(10.4,4.9));x=np.arange(4);width=.16
    comps=['pad','stand','access','taxi','merge'];names=['FATO','주기장','입출구','지상이동','공통 공역']
    for j,(key,name) in enumerate(zip(comps,names)):
        vals=[]
        for l in ['compact','linear','twin','fan']:
            v=upper_bound(Config(layout=l))[1][key];vals.append(min(v,260))
        ax.bar(x+(j-2)*width,vals,width,label=name)
    for i,l in enumerate(['compact','linear','twin','fan']):
        bound=upper_bound(Config(layout=l))[0];ax.plot([i-.44,i+.44],[bound,bound],c='#142d40',lw=3)
    ax.set(xticks=x,xticklabels=[SHORT[l] for l in ['compact','linear','twin','fan']],ylim=(0,290),ylabel='개별 자원 상한 회/시간',title='가장 낮은 자원이 전체 상한을 결정한다');ax.legend(ncol=5,fontsize=11);ax.grid(axis='y');fig.tight_layout()
    save(fig,'08_resource_limits','검은 선은 전체 상한. 260회/시간 막대는 그 이상이거나 해당 공통 병목이 없다는 뜻이다. 단순 최솟값은 필요조건이며 순서 제약에 따른 예약 손실을 포함하지 않는다.')

    stands=list(range(4,25,4));turns=[6,8,10,12,15,20]
    mat=np.array([[min(192,240,2*s*60/t) for s in stands] for t in turns])
    fig,ax=plt.subplots(figsize=(9.7,5.1));im=ax.imshow(mat,cmap='YlGnBu',aspect='auto',vmin=0,vmax=200)
    ax.set(xticks=range(len(stands)),xticklabels=stands,yticks=range(len(turns)),yticklabels=turns,xlabel='주기장 수',ylabel='평균 회전시간 분',title='4개 독립 FATO와 4개 입출구의 지상 수용 상한')
    for i in range(len(turns)):
        for j in range(len(stands)):ax.text(j,i,f'{mat[i,j]:.0f}',ha='center',va='center',color='white' if mat[i,j]>115 else '#173242')
    fig.colorbar(im,ax=ax,label='이착륙 합계 회/시간');fig.tight_layout()
    save(fig,'09_stand_turn_heatmap','공역 60초, FATO 75초, 회전 중인 항공기가 FATO를 비우고 주기장을 사용한다는 가정이다. 회전시간에는 충전·탑승·점검의 실제 중첩 가능 여부를 반영해야 한다.')

    for factor,key,xlabel,name,title in [
        ('direction_imbalance','demand_peak_share','가장 혼잡한 방향의 수요 비율','10_imbalance','방향별 수요 쏠림'),
        ('air_headway','air_s','공역 자원 점유 간격 초','11_headway','분리 간격 민감도'),
        ('turnaround','turn_s','평균 회전시간 분','12_turnaround','회전시간 민감도'),
        ('turnaround_variability','turn_cv','회전시간 변동계수 CV','13_variability','회전시간 불확실성')]:
        fig,axs=plt.subplots(1,2,figsize=(11.2,4.7))
        for l in ['compact','twin','fan','compact_independent']:
            subset=pick(sens,factor=factor,layout=l);xs=sorted(set(r[key] for r in subset))
            for ax,metric,scale in [(axs[0],'throughput_mov_h',1),(axs[1],'p95_arrival_delay_s',60)]:
                vs=[avg_ci(pick(subset,**{key:x}),metric) for x in xs]
                xx=[x/60 if factor=='turnaround' else x for x in xs]
                ax.errorbar(xx,[v[0]/scale for v in vs],yerr=[v[1]/scale for v in vs],fmt='o-',capsize=3,label=SHORT[l],color=COLORS[l],ms=4)
                ax.set_xlabel(xlabel);ax.grid(axis='y')
        axs[0].set_ylabel('이착륙 합계 회/시간');axs[1].set_ylabel('도착 예약 지연 p95 평균 분')
        axs[0].set_title(title+'에 따른 처리량');axs[1].set_title('수요 120회/시간 고정')
        axs[0].legend(fontsize=11,ncol=2);fig.tight_layout()
        save(fig,name,f'{title}만 바꾼 별도 실험. 입출구 4개, 수요 120회/시간, 반복 20회. 오차막대는 반복 평균의 95% t 신뢰구간이며 실제 기체·기상의 모델 오차를 포함하지 않는다.')

    angles=np.linspace(0,160,161);cap=60*np.cos(np.deg2rad(angles/2))
    fig,axs=plt.subplots(1,2,figsize=(11.2,4.6));axs[0].plot(angles,cap,lw=2.5,color='#527dab')
    axs[0].set(xlabel='두 진입 경로의 교차각 도',ylabel='교차 자원 상한 회/시간',title='동일 고도 교차점의 이상화된 기하 효과',xlim=(0,160),ylim=(0,70));axs[0].grid()
    xx=np.linspace(.1,.9,81)
    for a,d in [(1,1),(1,3),(2,2),(3,1)]:
        yy=np.minimum(144,np.minimum(a*60/xx,d*60/(1-xx)))
        axs[1].plot(xx,yy,label=f'입 {a} + 출 {d}',ls='--' if (a,d)==(1,1) else '-',zorder=6 if (a,d)==(1,1) else 2)
    axs[1].set(xlabel='도착 비율',ylabel='총 이동 상한 회/시간',title='전용 입출구의 수요 비율 적합성',ylim=(0,165));axs[1].legend(ncol=2,fontsize=11);axs[1].grid()
    fig.tight_layout();save(fig,'14_junction_direction','왼쪽은 NASA Lee 등 2023 식 5의 동일속도·무풍·동일고도 가정에서 S/v=60초를 둔 별도 계산이다. 정면 대향에 근접한 경로는 이 식으로 운용을 정당화할 수 없다. 오른쪽은 독립 전용 레인당 60회/시간을 가정한 상한이며 주 비교의 양방향 섹터 수 K와 다른 지표다.')

    fig,axs=plt.subplots(1,2,figsize=(11.2,4.6));labels=['compact','twin','fan','compact_independent']
    for ax,metric,scale in [(axs[0],'throughput_mov_h',1),(axs[1],'p95_arrival_delay_s',60)]:
        base=[];closed=[];err=[]
        for l in labels:
            base.append(avg_ci(pick(main,layout=l,sectors=4,demand_mov_h=120),metric)[0]/scale)
            m,e=avg_ci(pick(sens,factor='closure',layout=l),metric);closed.append(m/scale);err.append(e/scale)
        x=np.arange(4);ax.bar(x-.18,base,.36,label='정상',color='#7997ae');ax.bar(x+.18,closed,.36,yerr=err,capsize=3,label='FATO 1개 30분 폐쇄',color='#c78158')
        ax.set(xticks=x,xticklabels=[SHORT[l] for l in labels]);ax.tick_params(axis='x',labelrotation=15);ax.grid(axis='y')
    axs[0].set_ylabel('4시간 창 평균 회/시간');axs[1].set_ylabel('도착 예약 지연 p95 평균 분');axs[0].legend(fontsize=11);fig.tight_layout()
    save(fig,'15_closure','3.0~3.5시간의 FATO 1개 폐쇄를 예약 전에 알려준 경우다. 예고 없는 고장, 복행, 공중 재계획, 장애 전파를 시험한 결과가 아니다. 4시간 평균은 폐쇄 중 순간 손실을 희석한다.')

    fig,axs=plt.subplots(1,2,figsize=(11.1,4.7));ratio=np.linspace(1,4,100)
    axs[0].plot(ratio,2.4/ratio,label='분산 상한 144 / 집중 상한 60',color='#149382',lw=2.5)
    axs[0].axhline(1,c='#9aabb8',ls='--');axs[0].axvline(2.4,c='#9aabb8',ls='--')
    axs[0].set(xlabel='분산 배치 면적 / 집중 배치 면적',ylabel='단위면적당 처리 상한의 비',title='면적이 2.4배이면 상한 기준 효율이 같다');axs[0].grid()
    x=[1,2,3,4];vals=[60,60,80,144];labs=['기존 집중','입출구만 증설','공역 분리','지상 병목도 해소']
    axs[1].bar(x,vals,color=['#c35d4d','#c35d4d','#ca982f','#149382']);axs[1].set(xticks=x,xticklabels=labs,ylabel='작업량 상한 회/시간',ylim=(0,165),title='증설 순서에 따른 한계 효과');axs[1].tick_params(axis='x',labelrotation=15)
    for i,v in zip(x,vals):axs[1].text(i,v+3,str(v),ha='center')
    fig.tight_layout();save(fig,'16_land_and_upgrade','면적은 실제 부지 추정치가 아니라 손익분기 조건을 보여주는 가로축 변수다. 오른쪽은 동일 4 FATO·12 주기장에 대해 공통공역과 공통유도로를 순차 제거한 상한 계산이다. 공사비나 소음 비용은 계산하지 않았다.')

    fig,axs=plt.subplots(1,4,figsize=(11.4,3.4))
    cases=[('개방 평지',[0,1,2,3]),('하천변 띠형',[0,1]),('도심 협곡',[0]),('옥상 모서리',[0,2])]
    ends=[(0,1.6),(0,-1.6),(-1.6,0),(1.6,0)]
    for ax,(title,open_sides) in zip(axs,cases):
        ax.set(xlim=(-2,2),ylim=(-2,2),aspect='equal');ax.axis('off')
        ax.add_patch(Rectangle((-.85,-.85),1.7,1.7,fc='#edf4f2',ec='#149382'))
        for x in (-.4,.4):
            for y in (-.4,.4):ax.add_patch(Circle((x,y),.2,fc='white',ec='#149382'))
        for i,(x,y) in enumerate(ends):
            if i in open_sides:ax.annotate('',xy=(x,y),xytext=(x*.45,y*.45),arrowprops={'arrowstyle':'->','color':'#397c9b','lw':2})
            elif x==0:ax.plot([-1.1,1.1],[y*.8,y*.8],c='#a97769',lw=6)
            else:ax.plot([x*.8,x*.8],[-1.1,1.1],c='#a97769',lw=6)
        ax.set_title(title,fontsize=11)
    fig.tight_layout();save(fig,'17_site_edges','열린 방향 수에 따른 개념도. 갈색은 장애물·민감지역 등으로 접근이 제한된 면, 화살표는 검토 가능한 방향이다. 실제 기상·장애물·소음 자료를 넣어야 유효 입출구 수를 결정할 수 있다.')

    # Per-case recommendation grid and summary remain available for reproducible authoring.
    keyrows=[]
    for l in LAYOUTS:
        high=next(r for r in summary if r['layout']==l and r['sectors']==4 and r['demand_mov_h']==180)
        mid=next(r for r in summary if r['layout']==l and r['sectors']==4 and r['demand_mov_h']==90)
        passing=[r['demand_mov_h'] for r in summary if r['layout']==l and r['sectors']==4
                 and r['p95_arrival_delay_s']+r['p95_arrival_delay_s_ci95']<=300
                 and r['origin_backlog_growth_per_h']<=1]
        keyrows.append({'layout':l,'name':LAYOUTS[l],'upper_bound':upper_bound(Config(layout=l))[0],
                        'throughput_180':high['throughput_mov_h'],'throughput_ci95':high['throughput_mov_h_ci95'],
                        'arrival_p95_at90_min':mid['p95_arrival_delay_s']/60,
                        'screened_demand_max':max(passing) if passing else 0})
    (OUT/'summary.json').write_text(json.dumps({'key_results':keyrows,'captions':CAPTIONS},ensure_ascii=False,indent=2),encoding='utf-8')
    print(json.dumps(keyrows,ensure_ascii=False,indent=2))

if __name__=='__main__':main()

// The areas the operator names (서울권, 울산권): every 울산 group is 울산권, the capital area's groups are 서울권.
export const regionOf=group=>group.startsWith('울산')?'울산권':/^(수도권|서울|인천|경기)/.test(group)?'서울권':null;
